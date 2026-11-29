import XCTest
@testable import CairnKit

/// A vault server in memory, like `FakeServer` for the notes.
final class FakeVaultServer: VaultAPI, @unchecked Sendable {
    var items: [String: VaultItemRow] = [:]
    var offline = false
    var clock = 0
    var calls: [String] = []

    private func stamp() -> String { clock += 1; return String(format: "2026-11-29T12:00:%02d.000Z", clock) }
    private func online() throws { if offline { throw CairnError.network("hors ligne") } }

    @discardableResult
    func put(_ id: String, _ blob: String) -> VaultItemRow {
        let row = VaultItemRow(id: id, data: blob, updatedAt: stamp())
        items[id] = row
        return row
    }

    func vault() async throws -> (meta: VaultMeta?, items: [VaultItemRow]) {
        try online()
        return (try JSONDecoder().decode(VaultMeta.self, from: Data(WebVault.meta.utf8)), Array(items.values))
    }
    func addVaultItem(_ blob: String) async throws -> VaultItemRow {
        try online(); calls.append("add \(blob)")
        return put("v\(items.count + 1)", blob)
    }
    func updateVaultItem(_ id: String, _ blob: String, ifUpdatedAt: String?) async throws -> VaultItemRow {
        try online(); calls.append("update \(id)")
        guard let row = items[id] else { throw CairnError.notFound }
        if let ifUpdatedAt, ifUpdatedAt != row.updatedAt { throw CairnError.vaultConflict(row) }
        return put(id, blob)
    }
    func deleteVaultItem(_ id: String) async throws {
        try online(); calls.append("delete \(id)")
        guard items.removeValue(forKey: id) != nil else { throw CairnError.notFound }
    }
}

final class VaultOfflineTests: XCTestCase {
    @discardableResult
    func push(_ state: inout VaultOfflineState, _ api: FakeVaultServer, relabel: (String) -> String? = { _ in nil }) async -> Int {
        var conflicts = 0
        while let op = state.begin() {
            do {
                let result = try await VaultSync.send(op, api: api)
                if case .conflict = result { conflicts += 1 }
                state.finish(op, result, relabel: relabel)
            } catch {
                state.abort()
                break
            }
        }
        return conflicts
    }

    func pull(_ state: inout VaultOfflineState, _ api: FakeVaultServer) async throws {
        state.merge(serverRows: try await api.vault().items)
    }

    func testAddsAndEditsOfflineThenSends() async throws {
        let api = FakeVaultServer()
        api.put("a", "v1.vps.1")
        var state = VaultOfflineState()
        try await pull(&state, api)

        api.offline = true
        let added = state.addLocal("v1.github.1")
        state.editLocal(added.id, blob: "v1.github.2")
        state.editLocal("a", blob: "v1.vps.2")
        state.editLocal("a", blob: "v1.vps.3")
        XCTAssertEqual(state.pending.count, 2, "les modifications d'un même élément se regroupent")
        await push(&state, api)
        XCTAssertEqual(state.pending.count, 2, "sans réseau, rien ne part")
        XCTAssertEqual(state.row(added.id)?.data, "v1.github.2")

        api.offline = false
        await push(&state, api)
        try await pull(&state, api)
        XCTAssertTrue(state.pending.isEmpty)
        XCTAssertEqual(api.items["a"]?.data, "v1.vps.3")
        XCTAssertEqual(api.calls, ["add v1.github.2", "update a"])
        XCTAssertEqual(Set(state.rows.map(\.data)), ["v1.vps.3", "v1.github.2"])
        XCTAssertEqual(state.row(added.id)?.id, "v2", "l'ancien id local mène au nouvel élément")
    }

    func testEditWhileCreateIsTravelling() async throws {
        let api = FakeVaultServer()
        var state = VaultOfflineState()
        let added = state.addLocal("v1.x.1")
        let op = state.begin()!
        state.editLocal(added.id, blob: "v1.x.2")
        let result = try await VaultSync.send(op, api: api)
        state.finish(op, result)
        await push(&state, api)
        XCTAssertEqual(api.items.values.map(\.data), ["v1.x.2"])
        XCTAssertEqual(api.calls, ["add v1.x.1", "update v1"])
    }

    func testConflictKeepsBothVersions() async throws {
        let api = FakeVaultServer()
        api.put("a", "v1.web.1")
        var state = VaultOfflineState()
        try await pull(&state, api)

        state.editLocal("a", blob: "v1.app.1")
        api.put("a", "v1.web.2") // changed on the web meanwhile
        let conflicts = await push(&state, api) { "\($0).conflit" }
        try await pull(&state, api)

        XCTAssertEqual(conflicts, 1)
        XCTAssertEqual(api.items["a"]?.data, "v1.web.2", "la version du serveur n'est pas écrasée")
        XCTAssertEqual(Set(api.items.values.map(\.data)), ["v1.web.2", "v1.app.1.conflit"])
        XCTAssertTrue(state.pending.isEmpty)
        XCTAssertEqual(state.rows.count, 2)
    }

    func testConflictWithLockedVaultKeepsBlobAsIs() async throws {
        let api = FakeVaultServer()
        api.put("a", "v1.web.1")
        var state = VaultOfflineState()
        try await pull(&state, api)
        state.editLocal("a", blob: "v1.app.1")
        api.put("a", "v1.web.2")
        await push(&state, api)
        XCTAssertEqual(Set(api.items.values.map(\.data)), ["v1.web.2", "v1.app.1"])
    }

    func testEditOfItemDeletedElsewhereBecomesNewItem() async throws {
        let api = FakeVaultServer()
        api.put("a", "v1.web.1")
        var state = VaultOfflineState()
        try await pull(&state, api)
        state.editLocal("a", blob: "v1.app.1")
        api.items["a"] = nil
        try await pull(&state, api)
        XCTAssertEqual(state.row("a")?.data, "v1.app.1", "gardé tant que la modification attend")
        await push(&state, api)
        try await pull(&state, api)
        XCTAssertEqual(api.items.values.map(\.data), ["v1.app.1"])
        XCTAssertEqual(state.rows.map(\.data), ["v1.app.1"])
    }

    func testDeleteOffline() async throws {
        let api = FakeVaultServer()
        api.put("a", "v1.a")
        api.put("b", "v1.b")
        var state = VaultOfflineState()
        try await pull(&state, api)
        api.offline = true
        state.deleteLocal("a")
        let local = state.addLocal("v1.c")
        state.deleteLocal(local.id)
        XCTAssertEqual(state.pending.count, 1, "un élément créé puis supprimé hors ligne ne part jamais")
        api.offline = false
        try await pull(&state, api)
        XCTAssertNil(state.row("a"), "la suppression en attente reste visible")
        await push(&state, api)
        try await pull(&state, api)
        XCTAssertEqual(api.calls, ["delete a"])
        XCTAssertEqual(state.rows.map(\.id), ["b"])
    }

    func testConflictThenDeleteHereKeepsTheOtherVersion() async throws {
        let api = FakeVaultServer()
        api.put("a", "v1.web.1")
        var state = VaultOfflineState()
        try await pull(&state, api)
        state.editLocal("a", blob: "v1.app.1")
        let op = state.begin()!
        state.deleteLocal("a")
        api.put("a", "v1.web.2")
        let result = try await VaultSync.send(op, api: api)
        state.finish(op, result)
        await push(&state, api)
        XCTAssertEqual(api.items.values.map(\.data), ["v1.web.2"], "la suppression visait la version d'ici, pas celle de l'autre appareil")
        XCTAssertTrue(state.pending.isEmpty)
    }

    func testOfflineCopyIsKeptForItsServerOnly() throws {
        var state = VaultOfflineState()
        state.addLocal("v1.x")
        let meta = try JSONDecoder().decode(VaultMeta.self, from: Data(WebVault.meta.utf8))
        let snapshot = VaultCache.Snapshot(meta: meta, items: state.rows, savedAt: Date(), pending: state.pending, aliases: [:], server: "https://a")
        let data = try JSONEncoder().encode(snapshot)
        let back = try JSONDecoder().decode(VaultCache.Snapshot.self, from: data)
        XCTAssertEqual(back.offline(for: "https://a").pending.count, 1)
        XCTAssertTrue(back.offline(for: "https://b").pending.isEmpty)

        // A copy written before this version (no line of changes) still opens.
        let old = #"{"meta":\#(WebVault.meta),"items":[{"id":"i","data":"v1.a","updatedAt":"x"}],"savedAt":0}"#
        let legacy = try JSONDecoder().decode(VaultCache.Snapshot.self, from: Data(old.utf8))
        XCTAssertEqual(legacy.offline(for: "https://a").rows.map(\.id), ["i"])
    }
}
