import Foundation

@main struct Checks {
    static func main() throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at:root,withIntermediateDirectories:true)
        defer { try? FileManager.default.removeItem(at:root) }
        func usage(_ n:Int,_ c:Int,_ o:Int,_ r:Int=0) -> Object {
            ["input_tokens":n,"cached_input_tokens":c,"output_tokens":o,"reasoning_output_tokens":r,"total_tokens":n+o]
        }
        func ordered(_ type:String,_ payload:Object) -> Data {
            var d = Data("{\"type\":\"\(type)\",\"payload\":".utf8)
            d.append(try! JSONSerialization.data(withJSONObject:payload))
            d.append(Data("}\n".utf8))
            return d
        }
        func count(_ total:Object,_ last:Object) -> Data {
            ordered("event_msg",["type":"token_count","info":["total_token_usage":total,"last_token_usage":last,"model_context_window":200],
                                 "rate_limits":["primary":["used_percent":30,"window_minutes":10080],"secondary":NSNull()]])
        }
        func record(_ id:String,_ turn:String,_ u:Object,_ total:Object,_ t:Object,model:String="A") -> Data {
            ordered("token_usage_record",["thread_id":"main","turn_id":turn,"response_id":id,"model":model,
                                         "usage":u,"thread_token_usage":total,"turn_token_usage":t])
        }
        var n = 0
        func check(_ condition:Bool,_ message:String) {
            guard condition else { fatalError(message) }
            n+=1
        }
        let a = usage(80,60,10,4), b = usage(120,80,10,2), ab = usage(200,140,20,6)
        let c = usage(20,10,5,1), abc = usage(220,150,25,7)
        let one = record("r1","t1",a,a,a)
        let file = root.appendingPathComponent("test.jsonl")
        let reader = RolloutReader(file:file,id:"main")
        var bytes = ordered("response_item",["type":"message","content":String(repeating:"x",count:2_000_000)])
        bytes.append(one.dropLast())
        try bytes.write(to:file)
        var r = try reader.read()
        check(r.calls==0,"incomplete line")
        let writer = try FileHandle(forWritingTo:file)
        try writer.seekToEnd()
        try writer.write(contentsOf:Data([10]) + one + count(a,a))
        r = try reader.read()
        check(r.calls==1 && r.total.total==90,"deduplicate direct records and snapshots")
        check(r.total.hit==0.75 && r.total.fresh==20 && r.total.other==6,"subsets")
        check(r.quotas.count==1 && r.quotas[0].label=="每周" && r.quotas[0].fraction==0.7,"quota")
        try writer.write(contentsOf:record("r2","t1",b,ab,ab))
        try writer.write(contentsOf:ordered("compacted",["replacement_history":String(repeating:"z",count:1_200_000)]))
        try writer.write(contentsOf:count(a,usage(25,0,0)))
        try writer.write(contentsOf:ordered("event_msg",["type":"task_complete","turn_id":"t1","time_to_first_token_ms":1234]))
        r = try reader.read()
        check(r.turns.count==1 && r.turns[0].calls==2 && r.total.total==220,"turn sums")
        check(r.compactions==1 && r.remaining==175 && r.ratio==0.125,"compaction")
        check(r.turns[0].ttft==1234 && r.turns[0].state=="已完成","duration")
        try writer.write(contentsOf:record("r3","t2",c,abc,c,model:"B") + count(abc,c))
        try writer.write(contentsOf:ordered("event_msg",["type":"turn_aborted","turn_id":"t2"]))
        try writer.close()
        r = try reader.read()
        check(r.calls==3 && r.total.total==245 && !r.partial && r.skipped==0,"append")
        check(r.models.count==2 && r.turns.last?.state=="已中断","model and abort")
        r = try reader.read()
        check(r.calls==3,"unchanged read")
        try record("r3","t2",c,abc,c).write(to:file,options:.atomic)
        r = try reader.read()
        check(r.partial && r.calls==1 && r.total.total==245 && r.turns[0].usage.total==25,"inherited total")
        var old = ordered("event_msg",["type":"task_started","turn_id":"t1"])
        old.append(count(a,a) + count(a,a) + count(ab,b))
        old.append(ordered("event_msg",["type":"task_started","turn_id":"t2"]))
        old.append(count(abc,c))
        try old.write(to:file,options:.atomic)
        r = try reader.read()
        check(r.turns.count==2 && r.calls==3 && r.turns[0].usage.total==220,"legacy fallback")
        try Data().write(to:file)
        r = try reader.read()
        check(!r.hasData && r.quotas.isEmpty,"truncation")
        var l = Ledger(threadID:"main")
        l.consume(ordered("token_usage_record",["thread_id":"other","usage":a]))
        l.consume(ordered("event_msg",["type":"token_count","info":NSNull()]))
        check(!l.report.hasData && l.report.total.hit==nil,"ignore unrelated events")
        // The rate card is in USD per million uncached input / cached input / output.
        let rates: [(String, String, String, String)] = [
            ("gpt-6.3-astra","8","0.40","40"), ("gpt-6.2-astra","8","0.40","40"),
            ("gpt-6.2-sol","2","0.10","10"), ("gpt-6.1-sol","2","0.10","10"),
            ("gpt-6.1-terra","1","0.05","5"), ("gpt-6-astra","10","1","50"),
            ("gpt-6-sol","2","0.20","10"), ("gpt-6-luna","0.10","0.01","0.50"),
            ("gpt-5.6-sol","5","0.50","30"), ("gpt-5.6-terra","2","0.20","12"),
            ("gpt-5.6-luna","0.20","0.02","1.20")
        ]
        for (model,i,k,o) in rates {
            let rate = CodexRate.lookup(model)!
            let all = Usage(usage(2_000_000,1_000_000,1_000_000,250_000))!
            check(rate.input == Decimal(string:i) && rate.cached == Decimal(string:k)
                  && rate.output == Decimal(string:o)
                  && rate.estimate(all) == rate.input + rate.cached + rate.output, model)
        }
        check(CodexRate.lookup("gpt-6.3-astra-test") == nil,"no guessed rate")
        var priced = Ledger(threadID:"main")
        let astra = record("a","x",a,a,a,model:"gpt-6.3-astra")
        priced.consume(astra)
        priced.consume(astra)
        priced.consume(count(a,a))
        check(priced.report.cost.usd == Decimal(string:"0.000584"),"dedup, cached input, reasoning")
        priced.consume(record("b","x",b,ab,ab,model:"gpt-6.2-sol"))
        check(priced.report.turns[0].model=="多模型" && priced.report.turns[0].cost.usd == Decimal(string:"0.000772"),
              "mixed models in a single turn")
        check(priced.report.models["gpt-6.2-sol"]?.cost.usd == Decimal(string:"0.000188"),"model cost")
        priced.consume(record("c","y",c,abc,c,model:"unlisted"))
        check(priced.report.cost.usd == Decimal(string:"0.000772") && priced.report.cost.pricedTokens == 220
              && priced.report.cost.unpricedCalls == 1 && priced.report.turns[1].cost.usd == nil,"partial and unknown")
        var inherited = Ledger(threadID:"main")
        inherited.consume(record("b","x",b,ab,ab,model:"gpt-6.2-sol"))
        check(inherited.report.cost.pricedTokens==130 && inherited.report.turns[0].cost.pricedTokens==130
              && inherited.report.partial && inherited.report.cost.usd == Decimal(string:"0.000188"),"inherited tokens excluded")
        var legacy = Ledger(threadID:"main")
        legacy.consume(ordered("turn_context",["turn_id":"turn","model":"gpt-6-astra"]))
        legacy.consume(count(a,a))
        legacy.consume(count(a,a))
        check(legacy.report.cost.usd == Decimal(string:"0.00076"),"legacy price once")
        legacy.consume(ordered("event_msg",["type":"task_started","turn_id":"no-model"]))
        legacy.consume(count(ab,b))
        check(legacy.report.turns.last?.cost.usd == nil,"do not borrow previous turn's rate")
        var incomplete = Ledger(threadID:"main")
        var missing = a
        missing["cached_input_tokens"] = nil
        incomplete.consume(record("missing","x",missing,a,a,model:"gpt-6.3-astra"))
        check(incomplete.report.cost.usd == nil && incomplete.report.cost.unpricedCalls == 1,
              "missing cache counter cannot be billed as fresh input")
        print("PASS · \(n) checks")
    }
}
