import CairnKit
import Foundation
import Observation

/// The vault in the app. Items arrive encrypted and are opened here, on the device, with the vault
/// key. Like on the web, the key only lives in memory and the vault locks itself after 10 minutes
/// without use, or when the app goes to the background. With Face ID / Touch ID turned on, the key
/// also sits in the Keychain behind a biometric check (see VaultKeyStore).
@MainActor
@Observable
final class VaultModel {
    private(set) var meta: VaultMeta?
    /// The items as this device has them (encrypted), with the changes made offline and the line
    /// of those not sent yet.
    private(set) var offline = VaultOfflineState()
    private(set) var items: [VaultItem] = []
    private(set) var key: VaultKey?
    /// `nil` until the server answered; false when the vault was never created (on the web).
    private(set) var exists: Bool?
    private(set) var undecryptable = 0
    var selectedItemID: String?
    var biometricsEnabled = VaultKeyStore.isEnabled

    var isUnlocked: Bool { key != nil }
    var rows: [VaultItemRow] { offline.rows }
    var pendingCount: Int { offline.pending.count }
    func isWaiting(_ id: String) -> Bool { offline.hasPending(id) }

    private static let autoLock: Duration = .seconds(10 * 60)
    private var lockTask: Task<Void, Never>?
    private var server = ""
    private var isSyncing = false
    private var syncAgain = false

    // MARK: Loading and sync

    /// Picks up the copy kept on the device for this server, with the changes made offline: the
    /// vault reads (and changes) without network right from the start.
    func start(server: String) {
        self.server = server
        offline = VaultOfflineState()
        meta = nil
        exists = nil
        if let snapshot = VaultCache.load(), snapshot.server == nil || snapshot.server == server {
            meta = snapshot.meta
            offline = snapshot.offline(for: server)
            exists = true
        }
        decryptAll()
    }

    /// Sends the changes made offline, in order, then takes the server's items. Returns the names
    /// of the items that changed elsewhere meanwhile: the version written here was kept as a copy.
    /// Network errors are thrown; the changes stay in line.
    func sync(_ client: CairnClient) async throws -> [String] {
        if isSyncing { syncAgain = true; return [] }
        isSyncing = true
        defer { isSyncing = false }
        var conflicts: [String] = []
        repeat {
            syncAgain = false
            conflicts += try await push(client)
            let (meta, serverRows) = try await client.vault()
            self.meta = meta
            exists = meta != nil
            offline.merge(serverRows: meta == nil ? [] : serverRows)
            persist()
            decryptAll()
            if key != nil { AutoFillIdentities.replace(with: items) }
        } while syncAgain
        return conflicts
    }

    private func push(_ client: CairnClient) async throws -> [String] {
        var conflicts: [String] = []
        while let op = offline.begin() {
            let result: VaultOpResult
            do {
                result = try await VaultSync.send(op, api: client)
            } catch {
                offline.abort()
                throw error
            }
            let name = items.first { $0.id == op.itemID }?.data.name
            if case .conflict = result { conflicts.append(name ?? "Un élément") }
            if let changed = offline.finish(op, result, relabel: relabel), selectedItemID == changed.old {
                selectedItemID = changed.new
            }
            persist()
        }
        return conflicts
    }

    /// The copy kept after a conflict is named "… (conflit)", when the vault is open to rename it.
    private func relabel(_ blob: String) -> String? {
        guard let key, var data = try? key.decrypt(VaultItemRow(id: "", data: blob, updatedAt: "")).data else { return nil }
        data.name += " (conflit)"
        return try? key.encrypt(data)
    }

    /// The encrypted copy, for the next launch and the AutoFill extension.
    private func persist() {
        if let meta { VaultCache.save(meta: meta, state: offline, server: server) }
    }

    // MARK: Locking

    func unlock(password: String) async throws {
        guard let meta else { throw VaultError.unsupported("coffre introuvable") }
        // Argon2id takes a moment and 64 MiB: off the main thread.
        let key = try await Task.detached(priority: .userInitiated) {
            try VaultKey.unlock(password: password, meta: meta)
        }.value
        opened(with: key)
    }

    /// Returns false when cancelled, or when Face ID / Touch ID no longer opens the stored key.
    @discardableResult
    func unlockWithBiometrics() async -> Bool {
        guard biometricsEnabled else { return false }
        let reason = "Déverrouiller le coffre de Cairn"
        let key = await Task.detached(priority: .userInitiated) { VaultKeyStore.read(reason: reason) }.value
        guard let key else {
            // The system drops the item when Face ID or fingerprints change: back to the password.
            biometricsEnabled = VaultKeyStore.isEnabled
            return false
        }
        opened(with: key)
        return true
    }

    func setBiometrics(_ on: Bool) throws {
        if on {
            guard let key else { return }
            try VaultKeyStore.save(key)
        } else {
            VaultKeyStore.disable()
        }
        biometricsEnabled = VaultKeyStore.isEnabled
    }

    /// Called just before the key is forgotten, while it still works: an open locked note saves
    /// what was typed.
    var willLock: [String: () -> Void] = [:]

    func lock() {
        for handler in willLock.values { handler() }
        key = nil
        items = []
        selectedItemID = nil
        lockTask?.cancel()
    }

    /// Signing out forgets everything on this device.
    func forget() {
        lock()
        meta = nil
        offline = VaultOfflineState()
        exists = nil
        VaultKeyStore.disable()
        biometricsEnabled = false
        VaultCache.clear()
        AutoFillIdentities.clear()
    }

    /// Each use of the key pushes the auto-lock back.
    func touch() {
        guard key != nil else { return }
        lockTask?.cancel()
        lockTask = Task { [weak self] in
            try? await Task.sleep(for: Self.autoLock)
            guard !Task.isCancelled else { return }
            self?.lock()
        }
    }

    private func opened(with key: VaultKey) {
        self.key = key
        decryptAll()
        touch()
        AutoFillIdentities.replace(with: items)
    }

    private func decryptAll() {
        guard let key else { items = []; return }
        var failed = 0
        items = rows.compactMap { row in
            do { return try key.decrypt(row) } catch { failed += 1; return nil }
        }
        .sorted { $0.data.name.localizedStandardCompare($1.data.name) == .orderedAscending }
        undecryptable = failed
    }

    // MARK: Items

    /// Saved on the device first, encrypted, and sent with the next sync: works without network.
    func save(_ data: VaultItemData, id: String?) throws -> VaultItem {
        guard let key else { throw VaultError.unsupported("coffre verrouillé") }
        guard meta != nil else { throw VaultError.unsupported("coffre introuvable") }
        touch()
        let blob = try key.encrypt(data)
        let row: VaultItemRow
        if let id {
            guard let edited = offline.editLocal(id, blob: blob) else { throw CairnError.notFound }
            row = edited
        } else {
            row = offline.addLocal(blob)
        }
        persist()
        decryptAll()
        AutoFillIdentities.replace(with: items)
        return VaultItem(id: row.id, updatedAt: row.updatedAt, data: data)
    }

    func delete(_ id: String) {
        touch()
        offline.deleteLocal(id)
        persist()
        decryptAll()
        if let selected = selectedItemID, offline.resolve(selected) == offline.resolve(id) { selectedItemID = nil }
        AutoFillIdentities.replace(with: items)
    }

    // MARK: Locked notes

    func decryptNote(_ blob: String) throws -> String {
        guard let key else { throw VaultError.unsupported("coffre verrouillé") }
        touch()
        return try key.decrypt(blob)
    }

    func encryptNote(_ text: String) throws -> String {
        // Never fall back to saving readable text for a note meant to be encrypted.
        guard let key else { throw CairnError.server(0, "Le coffre s'est verrouillé. Déverrouille-le pour enregistrer.") }
        touch()
        return try key.encrypt(text)
    }
}
