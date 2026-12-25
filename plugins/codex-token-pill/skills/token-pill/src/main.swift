import AppKit
import Foundation

let arguments = Array(CommandLine.arguments.dropFirst())
func option(_ flag: String) -> String? {
    guard let i = arguments.firstIndex(of:flag), arguments.indices.contains(i+1) else { return nil }
    return arguments[i+1]
}
struct Choice: Encodable {
    let id: String
    let name: String
}
struct ViewState: Encodable {
    let id: String?
    let name: String?
    let message: String
    let source: String
    let report: Report
    let recent: [Choice]
    init(_ s: Snapshot) {
        id = s.thread?.id
        name = s.thread?.name
        message = s.message
        source = s.source
        report = s.report
        recent = s.recent.map { Choice(id:$0.id,name:$0.name) }
    }
}
func output<T:Encodable>(_ value:T) {
    let encoder = JSONEncoder()
    encoder.outputFormatting = [.sortedKeys]
    var bytes = (try? encoder.encode(value)) ?? Data("{}".utf8)
    bytes.append(10)
    FileHandle.standardOutput.write(bytes)
}
if arguments.contains("--json") {
    do {
        guard let id = option("--thread") ?? ProcessInfo.processInfo.environment["CODEX_THREAD_ID"],
              UUID(uuidString:id) != nil else { throw StoreError.noThread }
        let s = try Store(anchor:id).load(manual:id)
        guard s.report.hasData else { throw StoreError.noFile }
        output(s.report)
    } catch {
        fputs(((error as? StoreError)?.rawValue ?? "读取失败") + "\n", stderr)
        exit(1)
    }
    exit(0)
}
if arguments.contains("--bridge") {
    let store = Store()
    while let raw = readLine() {
        autoreleasepool {
            do {
                guard let query = try JSONSerialization.jsonObject(with:Data(raw.utf8)) as? Object else {throw StoreError.noThread}
                let manual = query["manual"] as? String ?? ""
                let id = query["id"] as? String ?? ""
                let selected = manual.isEmpty ? id : manual
                if !selected.isEmpty && UUID(uuidString:selected) == nil {throw StoreError.noThread}
                var s = try store.load(manual:selected.isEmpty ? nil : selected,force:query["force"] as? Bool == true)
                if !id.isEmpty && manual.isEmpty {s.source = "跟随会话"}
                output(ViewState(s))
            } catch {
                output(ViewState(Snapshot(message:(error as? StoreError)?.rawValue ?? "无法读取会话")))
            }
        }
    }
    exit(0)
}

let control = Notification.Name("local.codexx.Inline.control")
if let action = option("--control"), ["show","hide","cancel"].contains(action) {
    DistributedNotificationCenter.default().postNotificationName(control,object:action,userInfo:nil,deliverImmediately:true)
    exit(0)
}

final class Launcher: NSObject, NSApplicationDelegate {
    private var icon: NSStatusItem!
    private var waiting: Timer?
    private var bridge: Process?
    private let input = Pipe()
    private var paused = false
    private var codex: [NSRunningApplication] {
        NSRunningApplication.runningApplications(withBundleIdentifier:"com.openai.codex").filter { !$0.isTerminated }
    }
    func applicationDidFinishLaunching(_ notification:Notification) {
        icon = NSStatusBar.system.statusItem(withLength:NSStatusItem.squareLength)
        icon.button?.image = NSImage(systemSymbolName:"waveform.path.ecg",accessibilityDescription:"Token 透视")
        DistributedNotificationCenter.default().addObserver(self,selector:#selector(receive(_:)),name:control,object:nil)
        if !codex.isEmpty {
            if !arguments.contains("--when-quit") {
                let a = NSAlert()
                a.messageText = "Codex 已经在运行"
                a.informativeText = "底栏需要在启动时接入。可等你下次退出 Codex 后自动重开一次，不会关闭当前窗口。"
                a.addButton(withTitle:"退出后重开一次")
                a.addButton(withTitle:"取消")
                guard a.runModal() == .alertFirstButtonReturn else {NSApp.terminate(nil);return}
            }
            let watched = codex
            waiting = Timer.scheduledTimer(withTimeInterval:1,repeats:true) { [weak self] timer in
                guard watched.allSatisfy({$0.isTerminated}) else { return }
                timer.invalidate()
                self?.waiting = nil
                DispatchQueue.main.asyncAfter(deadline:.now()+1.2) { self?.launch() }
            }
            updateMenu()
        } else { launch() }
    }
    private func launch() {
        guard codex.isEmpty, bridge == nil else {NSApp.terminate(nil);return}
        let resources = Bundle.main.resourceURL!
        let saved = (try? String(contentsOf:resources.appendingPathComponent("node-path"),encoding:.utf8))?.trimmingCharacters(in:.whitespacesAndNewlines)
        let paths = [saved ?? "", "/opt/homebrew/bin/node","/usr/local/bin/node"]
        guard let path = paths.first(where:FileManager.default.isExecutableFile(atPath:)),
              FileManager.default.isExecutableFile(atPath:"/Applications/ChatGPT.app/Contents/MacOS/ChatGPT") else {
            fail();return
        }
        let p = Process()
        p.executableURL = URL(fileURLWithPath:path)
        p.arguments = [resources.appendingPathComponent("codex/launch.mjs").path]
        p.standardInput = input
        p.currentDirectoryURL = FileManager.default.homeDirectoryForCurrentUser
        p.terminationHandler = { proc in
            DispatchQueue.main.async {
                if proc.terminationStatus != 0 {self.fail()} else {NSApp.terminate(nil)}
            }
        }
        do {try p.run(); bridge=p;updateMenu()} catch {fail()}
    }
    private func fail() {
        let a=NSAlert()
        a.messageText="Token 透视启动失败"
        a.informativeText="请检查本机 Node.js、ChatGPT.app 的安装位置和启动入口。可以照常从原应用启动。"
        a.runModal()
        NSApp.terminate(nil)
    }
    private func updateMenu() {
        let menu = NSMenu()
        let title = waiting != nil ? "等待退出 Codex · 仅重开一次" : (paused ? "Token 透视 · 已暂停" : "Token 透视 · 输入框底栏")
        icon.button?.toolTip = title
        menu.addItem(withTitle:title,action:nil,keyEquivalent:"")
        menu.addItem(.separator())
        let item = menu.addItem(withTitle:waiting != nil ? "取消本次自动重开" : (paused ? "显示胶囊" : "隐藏胶囊"),
                                action:#selector(toggle),keyEquivalent:"")
        item.target=self
        icon.menu=menu
    }
    @objc private func receive(_ note:Notification) {
        guard let action=note.object as? String else {return}
        if action=="cancel" && waiting != nil {toggle()}
        if bridge != nil && ((action=="hide" && !paused) || (action=="show" && paused)) {toggle()}
    }
    @objc private func toggle() {
        if let waiting { waiting.invalidate();NSApp.terminate(nil);return }
        guard bridge?.isRunning == true else { return }
        paused.toggle()
        try? input.fileHandleForWriting.write(contentsOf:Data((paused ? "hide\n" : "show\n").utf8))
        updateMenu()
    }
}
let app = NSApplication.shared
app.setActivationPolicy(.accessory)
let delegate = Launcher()
app.delegate=delegate
app.run()
