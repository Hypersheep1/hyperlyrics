"""[INPUT]: 读取 single-dock、NodeRuntime 与 Finder 入口。用临时目录模拟部署、Dock 和 launchd。
[OUTPUT]: 检查注册、运行、过渡、启动上限及同名任务的所有权。
[POS]: 运行隔离副本，不运行实际部署入口。参数指向 scratchpad 中的工作目录。
[PROTOCOL]: Update this header on change, then check AGENTS.md
"""
import os
from pathlib import Path
import plistlib
import subprocess
import sys
import tempfile

src = Path(__file__).resolve().parents[1] / 'src'
work = Path(sys.argv[1]).resolve()
work.mkdir(parents=True, exist_ok=True)
native = (src / 'single-dock.swift').read_text()
first = native.index('let official =')
last = native.index('let support =', first)
native = native[:first] + '''let fixture = URL(fileURLWithPath: ProcessInfo.processInfo.environment["WATCH_FIXTURE"]!)
let official = fixture.appendingPathComponent("NetEaseMusic.app")
let source = fixture.appendingPathComponent("Release.app")
let home = fixture.appendingPathComponent("home")
''' + native[last:]
first = native.index('    let proc = Process()')
last = native.index('\n}', first)
native = native[:first] + '''    precondition(executable == "/bin/launchctl")
    let action = args[0]
    let trace = fixture.appendingPathComponent("trace")
    let previous = (try? String(contentsOf: trace, encoding: .utf8)) ?? ""
    try (previous + action + "\\n").write(to: trace, atomically: true, encoding: .utf8)
    let record = fixture.appendingPathComponent("job")
    switch action {
    case "print":
        let status = (try? String(contentsOf: record, encoding: .utf8)) ?? ""
        if status == "starting" {
            try "running".write(to: record, atomically: true, encoding: .utf8)
        }
        if status.isEmpty { return (113, "Bad request.\\nCould not find service \\"\\(label)\\" in domain for user gui: 501") }
        if status == "permission" { return (1, "Operation not permitted") }
        if status == "unknown" { return (113, "Unknown error") }
        let path = status == "foreign" ? "/foreign.plist" : agent.path
        let config = try parse(Data(contentsOf: agent))
        var arguments = config["ProgramArguments"] as! [String]
        if status == "foreign-arguments" { arguments[0] = "/foreign" }
        let state = status.hasPrefix("foreign") || status == "missing-pid" ? "running" :
            status == "starting" || status == "pending" ? "spawn scheduled" :
            status == "broken" ? "not running" : status
        let pid = state == "running" && status != "missing-pid" ? "\\tpid = 123\\n" : ""
        let argumentLines = arguments.map { "\\t\\t" + $0 + "\\n" }.joined()
        return (0, job + " = {\\n\\tpath = " + path + "\\n\\tstate = " + state + "\\n"
            + "\\targuments = {\\n" + argumentLines + "\\t}\\n" + pid
            + "\\tproperties = {\\n\\t\\tstate = running\\n\\t\\tpid = 456\\n\\t}\\n}\\n")
    case "bootstrap", "kickstart":
        if (try? String(contentsOf: record, encoding: .utf8)) != "broken" {
            try "running".write(to: record, atomically: true, encoding: .utf8)
        }
        return (0, "")
    case "bootout":
        try fm.removeItem(at: record)
        return (0, "")
    default:
        fatalError(action)
    }''' + native[last:]
for name, body in [('signature', ' return "fixture-signature"'),
                   ('pins', ' return []'), ('recentTiles', ' return []'),
                   ('setPin', ''), ('checkPin', ' return nil')]:
    first = native.index(' {', native.index('func ' + name + '(')) + 2
    last = native.index('\n}', first)
    native = native[:first] + body + native[last:]
main = work / 'main.swift'
main.write_text(native)
probe = work / 'probe'
subprocess.run(['xcrun', 'swiftc', '-swift-version', '5', '-module-cache-path', str(work / 'modules'),
                str(main), str(src / 'node-runtime.swift'), '-o', str(probe)], check=True)

label = 'io.github.hypersheep1.hyperlyrics'
failures = []

def write(path, value, executable=False):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(value)
    if executable:
        path.chmod(0o755)

def check(name, actual, expected):
    ok = actual == expected
    print(f'{name} {"PASS" if ok else "FAIL"} expected={expected!r} actual={actual!r}')
    if not ok:
        failures.append(name)

def run(status, verb, helper=True, legacy=False):
    root = Path(tempfile.mkdtemp(dir=work))
    home = root / 'home'
    support = home / 'Library/Application Support' / label
    installed = support / 'MeloLyrics.app'
    release = root / 'Release.app'
    official = root / 'NetEaseMusic.app'
    for app, bundle_id in [(release, label), (installed, label), (official, 'com.netease.163music')]:
        write(app / 'Contents/Info.plist', plistlib.dumps({'CFBundleIdentifier': bundle_id}).decode())
    write(release / 'Contents/MacOS/watch-player', '', True)
    node = home / '.local/bin/node'
    write(node, '#!/bin/sh\nif [ "$1" = -v ]; then echo v22.0.0; else echo node > "$WATCH_FIXTURE/finder"; fi\n', True)
    owner = support / 'HyperLyrics.app' if legacy else installed
    agent = home / 'Library/LaunchAgents' / (label + '.watch.plist')
    watch_args = [str(owner / 'Contents/MacOS/watch-player'), str(node), str(owner / 'Contents/Resources/apply-fonts.mjs')]
    write(agent, plistlib.dumps({'Label': label + '.watch', 'ProgramArguments': watch_args}).decode())
    if status:
        write(root / 'job', status)
    env = dict(os.environ, HOME=str(home), WATCH_FIXTURE=str(root), MELOLYRICS_NODE=str(node))
    if verb == 'finder':
        text = (src / 'launch').read_text()
        for system, stub in [('/bin/launchctl', 'legacy-print'), ('/usr/bin/open', 'open'), ('/usr/bin/osascript', 'alert')]:
            text = text.replace(system, str(root / stub))
        text = text.replace('/Applications/NetEaseMusic.app', str(official))
        write(root / 'legacy-print', '#!/bin/sh\ntest -f "$WATCH_FIXTURE/job"\n', True)
        write(root / 'open', '#!/bin/sh\necho open > "$WATCH_FIXTURE/finder"\n', True)
        write(root / 'alert', '#!/bin/sh\necho alert > "$WATCH_FIXTURE/finder"\n', True)
        launcher = release / 'Contents/MacOS/launch'
        write(launcher, text, True)
        if helper:
            (launcher.parent / 'single-dock').symlink_to(probe)
        result = subprocess.run(['/bin/zsh', str(launcher)], env=env, capture_output=True, text=True, timeout=15)
        trace = (root / 'trace').read_text().splitlines() if (root / 'trace').exists() else []
        return (root / 'finder').read_text().strip(), sorted(set(trace) - {'print'})
    if verb == 'install':
        # 先模拟正常安装，取产品生成的字节，构造同版本配置。
        (root / 'job').unlink(missing_ok=True)
        subprocess.run([probe, 'install'], env=env, check=True, capture_output=True, timeout=15)
        write(root / 'trace', '')
        if status:
            write(root / 'job', status)
        else:
            (root / 'job').unlink(missing_ok=True)
    result = subprocess.run([probe, verb], env=env, capture_output=True, text=True, timeout=15)
    trace = (root / 'trace').read_text().splitlines() if (root / 'trace').exists() else []
    return result.returncode == 0, [action for action in trace if action != 'print']

check('I03 停运重装', run('not running', 'install'), (True, ['kickstart']))
check('I04 停运校验', run('not running', 'verify'), (False, []))
check('I33 停运 Finder', run('not running', 'finder'), ('node', []))
check('I01 未注册安装', run('', 'install'), (True, ['bootstrap']))
check('I02 正常校验', run('running', 'verify'), (True, []))
check('I34 正常 Finder', run('running', 'finder'), ('open', []))
check('I16 健康重装', run('running', 'install'), (True, []))
check('过渡期间重装', run('starting', 'install'), (True, []))
check('停运唤起后超时', run('broken', 'install'), (False, ['kickstart']))
check('未注册 Finder', run('', 'finder'), ('node', []))
check('旧安装 Finder', run('running', 'finder', legacy=True), ('open', []))
check('缺少助手 Finder', run('', 'finder', helper=False), ('node', []))
for state in ['pending', 'missing-pid', 'foreign', 'foreign-arguments', 'permission', 'unknown']:
    check(state + ' verify', run(state, 'verify'), (False, []))
    check(state + ' Finder', run(state, 'finder'), ('node', []))
for state in ['foreign', 'foreign-arguments', 'permission', 'unknown']:
    check(state + ' 重装保护', run(state, 'install'), (False, []))
for state in ['permission', 'unknown']:
    check(state + ' 卸载保护', run(state, 'remove'), (False, []))
sys.exit(bool(failures))
