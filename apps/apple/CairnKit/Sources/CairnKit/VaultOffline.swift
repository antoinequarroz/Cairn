import Foundation

/// A change to the vault made on the device, waiting to reach the server. Like the items
/// themselves, `blob` is already encrypted: nothing readable waits in the line.
public struct VaultPendingOp: Codable, Hashable, Sendable, Identifiable {
    public enum Kind: Codable, Hashable, Sendable {
        /// An item created on the device. Its id is local ("local-…") until the server gives one.
        case create(id: String, blob: String)
        /// `base`: the server's `updatedAt` of the version this edit started from ("" while the
        /// item is still being created).
        case update(id: String, blob: String, base: String)
        case delete(id: String)
    }

    public let id: UUID
    public var kind: Kind

    init(_ kind: Kind) {
        id = UUID()
        self.kind = kind
    }

    public var itemID: String {
        switch kind {
        case let .create(id, _), let .update(id, _, _), let .delete(id): id
        }
    }
}

/// What the server said about a change to the vault.
public enum VaultOpResult: Sendable {
    case created(VaultItemRow)
    case updated(VaultItemRow)
    case deleted
    /// The item changed elsewhere (or was deleted there): the server's version stays. The version
    /// written on this device goes back in line as a new item (see `VaultOfflineState.finish`).
    case conflict(server: VaultItemRow?)
}

/// The vault as the device knows it: the server's items with the changes not sent yet applied on
/// top, and those changes in order. Everything in it is encrypted, so it can sit in the App Group
/// next to the AutoFill extension, which then also sees the logins added offline.
public struct VaultOfflineState: Codable, Sendable {
    public var rows: [VaultItemRow] = []
    public var pending: [VaultPendingOp] = []
    /// A local id that got its server id.
    public var aliases: [String: String] = [:]
    /// The change being sent: never merged with newer ones while it travels.
    public var inFlight: UUID?

    public init(rows: [VaultItemRow] = []) {
        self.rows = rows
    }

    public func resolve(_ id: String) -> String { aliases[id] ?? id }
    public func hasPending(_ id: String) -> Bool { pending.contains { $0.itemID == resolve(id) } }
    public func row(_ id: String) -> VaultItemRow? { rows.first { $0.id == resolve(id) } }

    // MARK: Changes made on the device

    @discardableResult
    public mutating func addLocal(_ blob: String, now: Date = Date()) -> VaultItemRow {
        let row = VaultItemRow(id: "local-\(UUID().uuidString.lowercased())", data: blob, updatedAt: OfflineState.iso(now))
        rows.insert(row, at: 0)
        pending.append(VaultPendingOp(.create(id: row.id, blob: blob)))
        return row
    }

    /// Returns the row as the device now has it, `nil` when the item is unknown here.
    @discardableResult
    public mutating func editLocal(_ rawID: String, blob: String) -> VaultItemRow? {
        let id = resolve(rawID)
        guard let i = rows.firstIndex(where: { $0.id == id }) else { return nil }
        let base = rows[i].updatedAt
        var row = rows.remove(at: i)
        row.data = blob
        rows.insert(row, at: 0)

        if let j = mergeable(id), case .create = pending[j].kind {
            pending[j].kind = .create(id: id, blob: blob)
        } else if let j = mergeable(id), case let .update(_, _, b) = pending[j].kind {
            pending[j].kind = .update(id: id, blob: blob, base: b)
        } else {
            // Still being created on the server: the base comes when it answers (see finish).
            let creating = pending.contains { if case .create = $0.kind { return $0.itemID == id } else { return false } }
            pending.append(VaultPendingOp(.update(id: id, blob: blob, base: creating ? "" : base)))
        }
        return row
    }

    public mutating func deleteLocal(_ rawID: String) {
        let id = resolve(rawID)
        rows.removeAll { $0.id == id }
        let neverSent = pending.contains { op in
            if case .create = op.kind { return op.itemID == id && op.id != inFlight }
            return false
        }
        pending.removeAll { $0.itemID == id && $0.id != inFlight }
        if !neverSent { pending.append(VaultPendingOp(.delete(id: id))) }
    }

    // MARK: Sending

    /// The next change to send, marked as travelling.
    public mutating func begin() -> VaultPendingOp? {
        guard let op = pending.first else { return nil }
        inFlight = op.id
        return op
    }

    /// The change did not reach the server (no network): it stays first in line.
    public mutating func abort() { inFlight = nil }

    /// The server answered. On a conflict, the newest version written here is kept as a new item,
    /// first in line: `relabel` renames it "… (conflit)" when the vault is open (it gets the blob
    /// and returns the new one, or `nil` to keep it as is). Returns the ids that changed: a local
    /// id that got its server id, or the item whose version here became that copy.
    @discardableResult
    public mutating func finish(_ op: VaultPendingOp, _ result: VaultOpResult, relabel: (String) -> String? = { _ in nil }) -> (old: String, new: String)? {
        inFlight = nil
        pending.removeAll { $0.id == op.id }
        let id = op.itemID
        switch result {
        case let .created(server):
            rename(id, to: server.id)
            rebase(server.id, from: "", to: server.updatedAt)
            absorb(server)
            return (id, server.id)
        case let .updated(server):
            if case let .update(_, _, base) = op.kind { rebase(id, from: base, to: server.updatedAt) }
            absorb(server)
            return nil
        case .deleted:
            return nil
        case let .conflict(server):
            var latest: String?
            if case let .update(_, b, _) = op.kind { latest = b }
            var deletedHere = false
            for later in pending where later.itemID == id {
                switch later.kind {
                case let .update(_, b, _): latest = b
                case .delete: deletedHere = true
                case .create: break
                }
            }
            // Nothing queued after this goes on top of the other version: neither the edits (they
            // go to the copy) nor a delete (it was meant for the version written here).
            pending.removeAll { $0.itemID == id }
            rows.removeAll { $0.id == id }
            if let server { rows.insert(server, at: 0) }
            guard let latest, !deletedHere else { return nil }
            let blob = relabel(latest) ?? latest
            let local = VaultItemRow(id: "local-\(UUID().uuidString.lowercased())", data: blob, updatedAt: OfflineState.iso(Date()))
            rows.insert(local, at: 0)
            pending.insert(VaultPendingOp(.create(id: local.id, blob: blob)), at: 0)
            return (id, local.id)
        }
    }

    // MARK: From the server

    /// The server's items replace ours, except those with changes not sent yet.
    public mutating func merge(serverRows: [VaultItemRow]) {
        let local = Dictionary(rows.map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a })
        let deleting = Set(pending.compactMap { op -> String? in if case .delete = op.kind { return op.itemID } else { return nil } })
        var merged: [VaultItemRow] = []
        var seen = Set<String>()
        for r in serverRows where !deleting.contains(r.id) {
            seen.insert(r.id)
            merged.append(hasPending(r.id) ? (local[r.id] ?? r) : r)
        }
        // Created here and not sent yet, or edited here and deleted elsewhere (the edit will become a copy).
        for r in rows where !seen.contains(r.id) && hasPending(r.id) && !deleting.contains(r.id) { merged.append(r) }
        rows = merged.sorted { $0.updatedAt > $1.updatedAt }
    }

    // MARK: Plumbing

    private func mergeable(_ id: String) -> Int? {
        guard let i = pending.lastIndex(where: { $0.itemID == id }), pending[i].id != inFlight else { return nil }
        if case .delete = pending[i].kind { return nil }
        return i
    }

    private mutating func rename(_ old: String, to new: String) {
        aliases[old] = new
        for (k, v) in aliases where v == old { aliases[k] = new }
        if let i = rows.firstIndex(where: { $0.id == old }) {
            rows[i] = VaultItemRow(id: new, data: rows[i].data, updatedAt: rows[i].updatedAt)
        }
        for i in pending.indices {
            switch pending[i].kind {
            case let .update(id, b, base) where id == old: pending[i].kind = .update(id: new, blob: b, base: base)
            case let .delete(id) where id == old: pending[i].kind = .delete(id: new)
            default: break
            }
        }
    }

    private mutating func rebase(_ id: String, from old: String, to new: String) {
        for i in pending.indices {
            if case let .update(pid, b, base) = pending[i].kind, pid == id, base == old {
                pending[i].kind = .update(id: id, blob: b, base: new)
            }
        }
    }

    /// Takes the server's version, but keeps the blob written meanwhile if more is waiting.
    private mutating func absorb(_ server: VaultItemRow) {
        guard let i = rows.firstIndex(where: { $0.id == server.id }) else {
            rows.insert(server, at: 0)
            return
        }
        if hasPending(server.id) {
            rows[i].updatedAt = server.updatedAt
        } else {
            rows[i] = server
        }
    }
}

/// What the vault sync needs from the server. `CairnClient` provides it; tests use a stand-in.
public protocol VaultAPI: Sendable {
    func vault() async throws -> (meta: VaultMeta?, items: [VaultItemRow])
    func addVaultItem(_ blob: String) async throws -> VaultItemRow
    func updateVaultItem(_ id: String, _ blob: String, ifUpdatedAt: String?) async throws -> VaultItemRow
    func deleteVaultItem(_ id: String) async throws
}

extension CairnClient: VaultAPI {}

public enum VaultSync {
    /// Sends one change. Network errors are thrown (the change stays in line); answers from the
    /// server, including a conflict, come back as a result.
    public static func send(_ op: VaultPendingOp, api: some VaultAPI) async throws -> VaultOpResult {
        switch op.kind {
        case let .create(_, blob):
            return .created(try await api.addVaultItem(blob))
        case let .update(id, blob, base):
            do {
                return .updated(try await api.updateVaultItem(id, blob, ifUpdatedAt: base.isEmpty ? nil : base))
            } catch let CairnError.vaultConflict(server) {
                return .conflict(server: server)
            } catch CairnError.notFound {
                return .conflict(server: nil)
            }
        case let .delete(id):
            do { try await api.deleteVaultItem(id) } catch CairnError.notFound {}
            return .deleted
        }
    }
}
