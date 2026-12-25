import Foundation

typealias Object = [String: Any]

struct Usage: Codable, Equatable {
    var input = 0, cached = 0, output = 0, reasoning = 0, total = 0
    var hasCacheCount = true
    var fresh: Int { max(0, input - cached) }
    var other: Int { max(0, output - reasoning) }
    var hit: Double? { input > 0 ? Double(cached) / Double(input) : nil }

    init() {}
    init?(_ value: Any?) {
        guard let d = value as? Object,
              let i = d["input_tokens"] as? Int, let o = d["output_tokens"] as? Int,
              (0...Int.max/4).contains(i), (0...Int.max/4).contains(o) else { return nil }
        input = i
        output = o
        let cacheCount = d["cached_input_tokens"] as? Int
        hasCacheCount = cacheCount.map { (0...i).contains($0) } ?? false
        cached = min(i, max(0, cacheCount ?? 0))
        reasoning = min(o, max(0, d["reasoning_output_tokens"] as? Int ?? 0))
        total = d["total_tokens"] as? Int ?? (i + o)
        guard total >= 0 && total <= Int.max/2 else { return nil }
    }
    static func + (a: Usage, b: Usage) -> Usage {
        var r = Usage()
        r.input = a.input + b.input
        r.cached = a.cached + b.cached
        r.hasCacheCount = a.hasCacheCount && b.hasCacheCount
        r.output = a.output + b.output
        r.reasoning = a.reasoning + b.reasoning
        r.total = a.total + b.total
        return r
    }
}

struct Turn: Codable {
    let id: String
    var model = ""
    var calls = 0
    var usage = Usage()
    var cost = Cost()
    var ttft: Int?
    var state = "进行中"
}
struct ModelUsage: Codable {
    let rate: CodexRate?
    var cost = Cost()
    var calls = 0
    var tokens = 0
}
struct Quota: Codable {
    let minutes: Int
    let usedPercent: Double
    let reset: Double?
    var label: String {
        if minutes == 10080 { return "每周" }
        if minutes % 1440 == 0 { return "\(minutes/1440) 天" }
        if minutes % 60 == 0 { return "\(minutes/60)h" }
        return "\(minutes)m"
    }
    var fraction: Double { min(1, max(0, 1 - usedPercent/100)) }
    var expired: Bool { reset.map { $0 <= Date().timeIntervalSince1970 } ?? false }
}

struct Report: Codable {
    var rateDate = CodexRate.checked
    var cost = Cost()
    var total = Usage()
    var turns = [Turn]()
    var models = [String:ModelUsage]()
    var last: Usage?
    var limit: Int?
    var context: Int? { last?.total }
    var ratio: Double? {
        guard let context, let limit, limit > 0 else { return nil }
        return Double(context) / Double(limit)
    }
    var quotas = [Quota]()
    var model = ""
    var compactions = 0
    var calls = 0
    var partial = false
    var skipped = 0
    var updated = ""
    var remaining: Int? {
        guard let limit, let context else { return nil }
        return max(0, limit - context)
    }
    var hasData: Bool { calls > 0 || total.total > 0 }
}

// The writer can append token_usage_record and its matching token_count on
// different reads. Prefer per-response accounting. A count after compaction
// is still useful for context, even if its cumulative number hasn't changed.
struct Ledger {
    let threadID: String
    private(set) var report = Report()
    private var seen = Set<String>()
    private var indices = [String:Int]()
    private var current = ""
    private var contextModels = [String:String]()
    private var direct = false
    private var lastCounter: Int?
    private var sum = 0
    private var legacyID = 0

    init(threadID: String) { self.threadID = threadID }
    private mutating func turn(_ key: String) -> Int {
        if let i = indices[key] { return i }
        let i = report.turns.count
        indices[key] = i
        report.turns.append(Turn(id: key, model: report.model))
        return i
    }
    private mutating func account(_ usage: Usage, id: String, cumulative: Usage?,
                                  turnTotal: Usage?, model: String, time: String) {
        let i = turn(id)
        let label = model.isEmpty ? "未标明模型" : model
        let rate = CodexRate.lookup(model)
        let amount = usage.hasCacheCount ? rate?.estimate(usage) : nil
        report.cost.include(amount, tokens: usage.total)
        report.turns[i].cost.include(amount, tokens: usage.total)
        var group = report.models[label] ?? ModelUsage(rate: rate)
        group.cost.include(amount, tokens: usage.total)
        group.tokens += usage.total
        group.calls += 1
        report.models[label] = group
        if report.turns[i].calls == 0 {
            report.turns[i].model = label
        } else if report.turns[i].model != label {
            report.turns[i].model = "多模型"
        }
        report.turns[i].calls += 1
        report.turns[i].usage = turnTotal ?? (report.turns[i].usage + usage)
        report.calls += 1
        report.total = cumulative ?? (report.total + usage)
        sum += usage.total
        report.partial = sum != report.total.total
        report.updated = time
        report.last = usage
    }

    mutating func consume(_ line: Data) {
        // Ignore message bodies, pictures, tool results and replacement histories.
        guard !line.isEmpty else { return }
        let prefix = String(decoding: line.prefix(128), as: UTF8.self)
        if prefix.contains("\"compacted\"") && !prefix.contains("\"response_item\"") {
            report.compactions += 1
            report.last = nil
            return
        }
        guard !prefix.contains("\"response_item\""),
              ["\"token_usage_record\"", "\"event_msg\"", "\"turn_context\""].contains(where: prefix.contains) else { return }
        guard line.count < 1_048_576,
              let row = try? JSONSerialization.jsonObject(with: line) as? Object,
              let kind = row["type"] as? String, let p = row["payload"] as? Object else {
            report.skipped += 1
            return
        }
        let time = row["timestamp"] as? String ?? ""
        let id = (p["turn_id"] as? String) ?? current
        if kind == "turn_context" {
            if !id.isEmpty { current = id }
            if let m = p["model"] as? String {
                contextModels[current] = m
                report.model = m
            }
            return
        }
        if kind == "token_usage_record" {
            if let tid = p["thread_id"] as? String, tid != threadID { return }
            guard let u = Usage(p["usage"]), u.total > 0 else { return }
            let total = Usage(p["thread_token_usage"])
            let turnTotal = Usage(p["turn_token_usage"])
            let key = (p["response_id"] as? String).flatMap { $0.isEmpty ? nil : $0 }
                ?? "\(id)/\(total?.total ?? -1)/\(turnTotal?.total ?? -1)/\(time)"
            guard seen.insert(key).inserted else { return }
            direct = true
            let model = p["model"] as? String ?? contextModels[id] ?? ""
            if !model.isEmpty { report.model = model }
            account(u, id: id, cumulative: total, turnTotal: turnTotal, model: model, time: time)
            return
        }
        guard kind == "event_msg" else { return }
        switch p["type"] as? String {
        case "task_started", "turn_started":
            legacyID += 1
            current = p["turn_id"] as? String ?? "turn-\(legacyID)"
            if let n = p["model_context_window"] as? Int, n > 0 { report.limit = n }
        case "task_complete", "turn_complete", "turn_aborted":
            if let i = indices[id] {
                report.turns[i].state = p["type"] as? String == "turn_aborted" ? "已中断" : "已完成"
                report.turns[i].ttft = p["time_to_first_token_ms"] as? Int
            }
        case "token_count":
            if let q = p["rate_limits"] as? Object, (q["limit_id"] as? String ?? "codex") == "codex" {
                let windows = ["primary", "secondary"].compactMap { key -> Quota? in
                    guard let v = q[key] as? Object, let n = v["window_minutes"] as? Int, n > 0,
                          let used = v["used_percent"] as? Double else { return nil }
                    return Quota(minutes: n, usedPercent: used, reset: v["resets_at"] as? Double)
                }
                if !windows.isEmpty { report.quotas = windows }
            }
            guard let info = p["info"] as? Object else { return }
            if let n = info["model_context_window"] as? Int, n > 0 { report.limit = n }
            let last = Usage(info["last_token_usage"])
            if let last { report.last = last }
            guard !direct, let total = Usage(info["total_token_usage"]), total.total > 0 else { return }
            guard total.total != lastCounter else { return }
            defer { lastCounter = total.total }
            guard let last, last.total > 0, total.total > (lastCounter ?? 0) else {
                report.total = total
                report.partial = true
                return
            }
            account(last, id: current, cumulative: total, turnTotal: nil, model: contextModels[current] ?? "", time: time)
        default: break
        }
    }
}

// Scan only appended bytes. Do not parse a line until its trailing newline
// arrives. Keep at most 1 MiB per record, including large attachment lines.
final class RolloutReader {
    let file: URL
    let id: String
    private var ledger: Ledger
    private var offset: UInt64 = 0
    private var inode: UInt64?
    private var remainder = Data()
    private var oversized = false
    init(file: URL, id: String) {
        self.file = file
        self.id = id
        ledger = Ledger(threadID: id)
    }
    func read() throws -> Report {
        let attrs = try FileManager.default.attributesOfItem(atPath: file.path)
        let size = (attrs[.size] as? NSNumber)?.uint64Value ?? 0
        let serial = (attrs[.systemFileNumber] as? NSNumber)?.uint64Value
        if inode != serial || size < offset {
            ledger = Ledger(threadID: id)
            offset = 0
            remainder.removeAll()
            oversized = false
            inode = serial
        }
        guard size > offset else { return ledger.report }
        let stream = try FileHandle(forReadingFrom: file)
        defer { try? stream.close() }
        try stream.seek(toOffset: offset)
        while offset < size, let block = try stream.read(upToCount: 262144), !block.isEmpty {
            var start = block.startIndex
            while start < block.endIndex {
                let end = block[start...].firstIndex(of: 10) ?? block.endIndex
                if !oversized {
                    remainder.append(block[start..<min(end, start + 1_048_576 - remainder.count)])
                    oversized = remainder.count == 1_048_576
                }
                if end < block.endIndex {
                    ledger.consume(remainder)
                    remainder.removeAll(keepingCapacity: true)
                    oversized = false
                }
                start = end + 1
            }
            offset += UInt64(block.count)
        }
        return ledger.report
    }
}
