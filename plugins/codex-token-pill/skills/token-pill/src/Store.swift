import Foundation
import SQLite3

enum StoreError: String, Error {
    case unavailable = "无法读取本地 Codex 索引"
    case noThread = "尚未找到本地对话"
    case noFile = "这个会话的本地记录暂不可用"
    case noRoute = "请打开本地对话或手动选择会话"
}

private final class Database {
    private var db: OpaquePointer?
    init(_ url: URL) throws {
        guard sqlite3_open_v2(url.path, &db, SQLITE_OPEN_READONLY | SQLITE_OPEN_NOMUTEX, nil) == SQLITE_OK else {
            sqlite3_close(db)
            db = nil
            throw StoreError.unavailable
        }
        sqlite3_busy_timeout(db, 150)
    }
    deinit { sqlite3_close(db) }

    func query(_ sql: String, _ args: [String] = []) throws -> [[String]] {
        var stmt: OpaquePointer?
        guard sqlite3_prepare_v2(db, sql, -1, &stmt, nil) == SQLITE_OK else { throw StoreError.unavailable }
        defer { sqlite3_finalize(stmt) }
        for (i, value) in args.enumerated() {
            sqlite3_bind_text(stmt, Int32(i + 1), value, -1, unsafeBitCast(-1, to: sqlite3_destructor_type.self))
        }
        var rows = [[String]]()
        while true {
            let s = sqlite3_step(stmt)
            if s == SQLITE_DONE { return rows }
            guard s == SQLITE_ROW else { throw StoreError.unavailable }
            rows.append((0..<sqlite3_column_count(stmt)).map { i in
                sqlite3_column_text(stmt, i).map { String(cString: $0) } ?? ""
            })
        }
    }
}

struct ThreadInfo: Identifiable, Equatable {
    let id: String
    let name: String
    let path: String
    init(_ row: [String]) {
        id = row[0]
        name = row[1].isEmpty ? "会话 · \(row[0].suffix(8))" : row[1]
        path = row[2]
    }
}
struct Snapshot {
    var thread: ThreadInfo?
    var source = ""
    var report = Report()
    var recent = [ThreadInfo]()
    var message = ""
}

final class Store {
    private let root: URL
    private let anchor: String?
    private var reader: RolloutReader?
    private var previousList = [ThreadInfo]()
    private var listTime = Date.distantPast
    private var owner: String?
    private var baseID: String?
    private let fields = "id,substr(name,1,100),rollout_path"
    private let acceptable = "archived=0 AND source IN ('vscode','cli','exec') AND (thread_source IS NULL OR thread_source='user')"
    init(home: URL? = nil, anchor: String? = nil) {
        let value = ProcessInfo.processInfo.environment["CODEX_HOME"]
        root = (home ?? value.map { URL(fileURLWithPath: $0) } ??
                FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent(".codex"))
            .resolvingSymlinksInPath()
        self.anchor = anchor
    }
    private func thread(_ db: Database, _ id: String) throws -> ThreadInfo? {
        guard UUID(uuidString: id) != nil else { return nil }
        return try db.query("SELECT \(fields) FROM threads WHERE id=? AND \(acceptable)", [id]).first.map(ThreadInfo.init)
    }
    private func route(_ base: String) throws -> String? {
        let db = try Database(root.appendingPathComponent(".codex-global-state.sqlite"))
        if owner == nil {
            owner = try db.query("SELECT scope FROM settings WHERE key=? LIMIT 1",
                                 ["thread-client-id-v1:local%3A\(base)"]).first?.first
        }
        guard let owner else { throw StoreError.noRoute }
        guard let text = try db.query("SELECT value FROM settings WHERE key='desktop-last-route-v1' AND scope=?",
                                      [owner]).first?.first,
              let object = try? JSONSerialization.jsonObject(with: Data(text.utf8), options:.fragmentsAllowed),
              let value = (object as? String) ?? ((object as? Object)?["route"] as? String) else { throw StoreError.noRoute }
        let path = value.split(separator:"?",maxSplits:1).first ?? ""
        let parts = path.split(separator: "/")
        guard parts.count == 2, parts[0] == "local", UUID(uuidString: String(parts[1])) != nil else { return nil }
        return String(parts[1])
    }

    func load(manual: String? = nil, force: Bool = false) throws -> Snapshot {
        let state = try Database(root.appendingPathComponent("state_5.sqlite"))
        if baseID == nil {
            if let anchor, try thread(state, anchor) != nil {
                baseID = anchor
            } else {
                baseID = try state.query("SELECT id FROM threads WHERE \(acceptable) AND source='vscode' ORDER BY updated_at_ms DESC LIMIT 1").first?.first
            }
        }
        guard let base = baseID else { throw StoreError.noThread }
        // Never populate the picker from a different account or a guardian review.
        let sameAccount = """
          creator_account_id IS (SELECT creator_account_id FROM threads WHERE id=?)
          AND creator_user_id IS (SELECT creator_user_id FROM threads WHERE id=?)
          """
        if force || Date().timeIntervalSince(listTime) > 12 {
            previousList = try state.query("""
              SELECT \(fields) FROM threads WHERE \(acceptable) AND \(sameAccount)
              ORDER BY updated_at_ms DESC LIMIT 30
              """, [base, base]).map(ThreadInfo.init)
            listTime = Date()
        }
        var snapshot = Snapshot(recent: previousList)
        let target: String?
        if let manual {
            target = manual
            snapshot.source = "已选会话"
        } else {
            do {
                target = try route(base)
                snapshot.source = "跟随窗口"
            } catch {
                target = anchor ?? previousList.first?.id
                snapshot.source = anchor == nil ? "最近活动" : "启动会话"
            }
        }
        guard let id = target, UUID(uuidString: id) != nil,
              let row = try state.query("SELECT \(fields) FROM threads WHERE id=? AND \(acceptable) AND \(sameAccount)", [id, base, base]).first else {
            snapshot.message = StoreError.noRoute.rawValue
            return snapshot
        }
        let info = ThreadInfo(row)
        snapshot.thread = info
        let file = URL(fileURLWithPath: info.path).resolvingSymlinksInPath()
        guard file.path.hasPrefix(root.appendingPathComponent("sessions").path + "/"),
              file.lastPathComponent.hasSuffix("-\(id).jsonl") else { throw StoreError.noFile }
        if force || file != reader?.file { reader = RolloutReader(file: file, id: id) }
        do {
            snapshot.report = try reader!.read()
            if !snapshot.report.hasData { snapshot.message = "等待第一条用量记录…" }
        } catch { snapshot.message = StoreError.noFile.rawValue }
        return snapshot
    }
}
