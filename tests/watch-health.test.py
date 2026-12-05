"""[INPUT]: 读取安装命令、安装助手、宿主选择、NodeRuntime 与 Finder 入口。用临时树模拟 Dock 和 launchd。
[OUTPUT]: 检查服务健康、部署所有权、路径选择、卸载保护和 Dock 写入回滚。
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
first = native.index('let applications =')
last = native.index('let selectedOfficial =', first)
native = native[:first] + """let fixture = URL(fileURLWithPath: ProcessInfo.processInfo.environment["WATCH_FIXTURE"]!)
let applications = fixture
""" + native[last:]
first = native.index('let source =')
last = native.index('let support =', first)
native = native[:first] + """let source = fixture.appendingPathComponent("Release.app")
let home = fixture.appendingPathComponent("home")
""" + native[last:]
first = native.index('    let proc = Process()')
last = native.index('\n}', first)
native = native[:first] + '''    if executable == "/usr/bin/codesign" { return (0, "CDHash=fixture") }
    if executable == "/usr/bin/killall" {
        if fm.fileExists(atPath: fixture.appendingPathComponent("edit-recent").path) {
            let recent = fixture.appendingPathComponent("recent-apps.plist")
            try fm.removeItem(at: recent)
            try fm.copyItem(at: fixture.appendingPathComponent("edited-recent"), to: recent)
        }
        if fm.fileExists(atPath: fixture.appendingPathComponent("fail-refresh").path) { throw Failure("模拟 Dock 刷新失败") }
        return (0, "")
    }
    precondition(executable == "/bin/launchctl")
    let action = args[0]
    let trace = fixture.appendingPathComponent("trace")
    let previous = (try? String(contentsOf: trace, encoding: .utf8)) ?? ""
    try (previous + action + "\\n").write(to: trace, atomically: true, encoding: .utf8)
    let record = fixture.appendingPathComponent("job")
    switch action {
    case "print":
        if args[1].hasSuffix("/" + legacyLabel) {
            return (113, "Could not find service \\"\\(legacyLabel)\\" in domain for user gui: 501")
        }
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
        if fm.fileExists(atPath: fixture.appendingPathComponent("write-log").path) {
            try "并发用户日志".write(to: logFile, atomically: true, encoding: .utf8)
        }
        if fm.fileExists(atPath: fixture.appendingPathComponent("fail-bootstrap").path) {
            throw Failure("模拟注册失败")
        }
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
native = native.replace('CFPreferencesAppSynchronize(dockDomain)', 'true')
native = native.replace('CFPreferencesCopyAppValue(', 'fixtureRead(').replace('CFPreferencesSetAppValue(', 'fixtureWrite(')
native += """
func fixtureRead(_ key: CFString, _ domain: CFString) -> Any? {
    let path = fixture.appendingPathComponent((key as String) + ".plist")
    guard let data = try? Data(contentsOf: path) else { return nil }
    return try! PropertyListSerialization.propertyList(from: data, options: [], format: nil)
}
func fixtureWrite(_ key: CFString, _ list: CFPropertyList, _ domain: CFString) {
    let path = fixture.appendingPathComponent((key as String) + ".plist")
    try! PropertyListSerialization.data(fromPropertyList: list, format: .xml, options: 0).write(to: path)
}
"""
main = work / 'main.swift'
main.write_text(native)
official_model = work / 'official-player.swift'
official_model.write_text((src / 'official-player.swift').read_text()
                          .replace('NetEaseMusic.app', 'LegacyMusic.app')
                          .replace('NeteaseMusic.app', 'StoreMusic.app'))
probe = work / 'probe'
subprocess.run(['xcrun', 'swiftc', '-swift-version', '5', '-module-cache-path', str(work / 'modules'),
                str(main), str(src / 'node-runtime.swift'), str(official_model), '-o', str(probe)], check=True)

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

def run(status, verb, helper=True, legacy=False, prepare=None, inspect=None, prime=True):
    root = Path(tempfile.mkdtemp(dir=work))
    home = root / 'home'
    support = home / 'Library/Application Support' / label
    installed = support / 'MeloLyrics.app'
    release = root / 'Release.app'
    official = root / 'LegacyMusic.app'
    for app, bundle_id in [(release, label), (installed, label), (official, 'com.netease.163music')]:
        write(app / 'Contents/Info.plist', plistlib.dumps({'CFBundleIdentifier': bundle_id}).decode())
    write(release / 'Contents/MacOS/watch-player', '', True)
    write(installed / 'Contents/Resources/apply-fonts.mjs', '')
    node = home / '.local/bin/node'
    write(node, '#!/bin/sh\nif [ "$1" = -v ]; then echo v22.0.0; elif [ "$1" != -e ]; then echo node > "$WATCH_FIXTURE/finder"; fi\n', True)
    owner = support / 'HyperLyrics.app' if legacy else installed
    agent = home / 'Library/LaunchAgents' / (label + '.watch.plist')
    watch_args = [str(owner / 'Contents/MacOS/watch-player'), str(node), str(owner / 'Contents/Resources/apply-fonts.mjs')]
    write(agent, plistlib.dumps({'Label': label + '.watch', 'ProgramArguments': watch_args}).decode())
    if status:
        write(root / 'job', status)
    env = dict(os.environ, HOME=str(home), WATCH_FIXTURE=str(root), MELOLYRICS_NODE=str(node))
    if prepare and verb != 'install':
        prepare(root, home, support, agent, official, release)
    if verb == 'finder':
        text = (src / 'launch').read_text().replace('/opt/homebrew/bin', str(root / 'opt/bin'))
        text = text.replace('/usr/local/bin', str(root / 'local/bin'))
        for system, stub in [('/bin/launchctl', 'legacy-print'), ('/usr/bin/open', 'open'), ('/usr/bin/osascript', 'alert')]:
            text = text.replace(system, str(root / stub))
        text = text.replace('/Applications/NetEaseMusic.app', str(official))
        text = text.replace('/Applications/NeteaseMusic.app', str(root / 'StoreMusic.app'))
        write(root / 'legacy-print', '#!/bin/sh\ntest -f "$WATCH_FIXTURE/job"\n', True)
        write(root / 'open', '#!/bin/sh\necho open > "$WATCH_FIXTURE/finder"\nprintf "%s\\n" "$1" > "$WATCH_FIXTURE/open-path"\n', True)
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
        if prime:
            subprocess.run([probe, 'install'], env=env, check=True, capture_output=True, timeout=15)
        write(root / 'trace', '')
        if status:
            write(root / 'job', status)
        else:
            (root / 'job').unlink(missing_ok=True)
        if prepare:
            prepare(root, home, support, agent, official, release)
    result = subprocess.run([probe, verb], env=env, capture_output=True, text=True, timeout=15)
    trace = (root / 'trace').read_text().splitlines() if (root / 'trace').exists() else []
    actual = (result.returncode == 0, [action for action in trace if action != 'print'])
    return inspect(root, home, support, agent, official, result, actual) if inspect else actual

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
def player_tile(target, bundle_id):
    return {'tile-type': 'file-tile',
            'tile-data': {'bundle-identifier': bundle_id, 'file-data': {'_CFURLString': target.as_uri()}}}

def missing_host(root, home, support, agent, official, release, *, pinned=True):
    import shutil
    shutil.rmtree(official)
    pins = [player_tile(official, 'com.netease.163music')] if pinned else []
    data = plistlib.dumps(pins + [{'tile-type': 'spacer-tile'}])
    (root / 'persistent-apps.plist').write_bytes(data)
    (root / 'original-pins').write_bytes(data)

def removal_result(root, home, support, agent, official, result, actual):
    return (*actual, agent.exists(), (support / 'MeloLyrics.app').exists(),
            (root / 'persistent-apps.plist').read_bytes() == (root / 'original-pins').read_bytes())

check('I09/H4 宿主缺失且有固定项', run('running', 'remove', prepare=missing_host, inspect=removal_result),
      (True, ['bootout'], False, False, True))
check('I10 宿主缺失且无固定项', run('running', 'remove',
      prepare=lambda *args: missing_host(*args, pinned=False), inspect=removal_result),
      (True, ['bootout'], False, False, True))
check('03 未知任务保留', run('foreign', 'remove', prepare=missing_host, inspect=removal_result),
      (False, [], True, True, True))
def rotated_log(root, home, support, agent, official, release, *, directory=False, legacy=False, ordinary=False):
    log_dir = home / 'Library/Logs' / ('HyperLyrics' if legacy else 'MeloLyrics')
    target = root / 'log-target'
    write(target / 'watch.log', '用户日志')
    if directory:
        log_dir.parent.mkdir(parents=True)
        log_dir.symlink_to(target, target_is_directory=True)
    elif ordinary:
        write(log_dir / 'watch.log', '本应用当前日志')
        write(log_dir / 'watch-rotated.log', '用户保留日志')
    else:
        log_dir.mkdir(parents=True)
        (log_dir / 'watch.log').symlink_to(target / 'watch.log')

def log_result(root, home, support, agent, official, result, actual):
    lines = root / 'log-target/watch.log'
    logs = home / 'Library/Logs'
    retained = [str(path.relative_to(logs)) for path in logs.glob('*/*') if path.is_symlink() or path.name != 'watch.log']
    retained += [path.name for path in logs.glob('*') if path.is_symlink()]
    return (*actual, agent.exists(), (lines.read_text() if lines.exists() else "已删除"), sorted(retained))

for args, retained in [
    ({}, ['MeloLyrics/watch.log']),
    ({'directory': True}, ['MeloLyrics']),
    ({'legacy': True, 'directory': True}, ['HyperLyrics']),
    ({'ordinary': True}, ['MeloLyrics/watch-rotated.log']),
]:
    check('A04 日志轮转 ' + str(args), run('running', 'remove',
          prepare=lambda *paths: rotated_log(*paths, **args), inspect=log_result),
          (True, ['bootout'], False, '用户日志', retained))
check('A04 未知身份仍保留任务', run('foreign', 'remove', prepare=rotated_log, inspect=log_result),
      (False, [], True, '用户日志', ['MeloLyrics/watch.log']))
def bad_client(root, home, support, agent, official, release, *, case):
    record = plistlib.loads(agent.read_bytes())
    client = Path(record['ProgramArguments'][2])
    if case == 'wrong':
        record['ProgramArguments'][2] = str(client.with_name('other.mjs'))
        agent.write_bytes(plistlib.dumps(record))
    elif case == 'missing':
        client.unlink()
    else:
        client.chmod(0)

for case in ['wrong', 'missing', 'unreadable']:
    check('I05 校验客户端 ' + case, run('running', 'verify',
          prepare=lambda *paths: bad_client(*paths, case=case)), (False, []))
def seed_recent(root, home, support, agent, official, release, *, pinned=True, refresh_failure=False, concurrent=False):
    if pinned:
        (root / 'persistent-apps.plist').write_bytes(plistlib.dumps([player_tile(official, 'com.netease.163music')]))
    recent = [
        player_tile(release, label), {'tile-type': 'third-party'},
        player_tile(official, 'com.netease.163music'), player_tile(official, 'com.netease.163music'),
    ]
    (root / 'recent-apps.plist').write_bytes(plistlib.dumps(recent))
    if refresh_failure:
        write(root / 'fail-refresh', '')
    if concurrent:
        write(root / 'edit-recent', '')
        (root / 'edited-recent').write_bytes(plistlib.dumps([{'tile-type': 'concurrent'}]))

def recent_result(root, home, support, agent, official, result, actual):
    tiles = plistlib.loads((root / 'recent-apps.plist').read_bytes())
    return (actual[0], [tile.get('tile-data', {}).get('bundle-identifier', tile['tile-type']) for tile in tiles],
            '模拟 Dock 刷新失败' in result.stderr, '回滚未完成' in result.stderr)

for concurrent, expected in [(False, [label, 'third-party', 'com.netease.163music', 'com.netease.163music']),
                             (True, ['concurrent'])]:
    check('I11 最近项回滚 ' + str(concurrent), run('running', 'install',
          prepare=lambda *paths: seed_recent(*paths, refresh_failure=True, concurrent=concurrent),
          inspect=recent_result), (False, expected, True, concurrent))
check('I12 最近项成功清理', run('running', 'install', prepare=seed_recent, inspect=recent_result),
      (True, ['third-party'], False, False))
check('I26 未固定时只保留一个官方最近项', run('running', 'install',
      prepare=lambda *paths: seed_recent(*paths, pinned=False), inspect=recent_result),
      (True, ['third-party', 'com.netease.163music'], False, False))
check('A15 verify 识别未固定的重复项', run('running', 'verify',
      prepare=lambda *paths: seed_recent(*paths, pinned=False)), (False, []))

def only_recent(root, home, support, agent, official, release, *, player):
    tile = player_tile(official, 'com.netease.163music') if player else {'tile-type': 'third-party'}
    (root / 'recent-apps.plist').write_bytes(plistlib.dumps([tile]))

for player, expected in [(False, 'third-party'), (True, 'com.netease.163music')]:
    check('A15 唯一入口 ' + str(player), run('running', 'install',
          prepare=lambda *paths: only_recent(*paths, player=player), inspect=recent_result),
          (True, [expected], False, False))
def failed_registration(root, home, support, agent, official, release, *, existing=False, concurrent=False):
    write(root / 'fail-bootstrap', '')
    if existing:
        (home / 'Library/Logs/MeloLyrics').mkdir(parents=True)
    if concurrent:
        write(root / 'write-log', '')

def log_directory_result(root, home, support, agent, official, result, actual):
    logs = home / 'Library/Logs/MeloLyrics'
    return (actual[0], logs.exists(), (logs / 'watch.log').is_file(), '模拟注册失败' in result.stderr)

for args, exists, contains in [({}, False, False), ({'existing': True}, True, False), ({'concurrent': True}, True, True)]:
    check('I28 安装失败后日志目录 ' + str(args), run('', 'install', prime=False,
          prepare=lambda *paths: failed_registration(*paths, **args), inspect=log_directory_result),
          (False, exists, contains, True))
def finder_runtime(root, home, support, agent, official, release, *, fallback):
    write(home / '.local/bin/node', '#!/bin/sh\nif [ "$1" = -e ]; then exit 1; fi\necho old > "$WATCH_FIXTURE/finder"\n', True)
    if fallback:
        write(root / 'opt/bin/node', '#!/bin/sh\nif [ "$1" = -e ]; then exit 0; fi\necho fallback > "$WATCH_FIXTURE/finder"\n', True)

for fallback in [False, True]:
    check('I31 Finder Node ' + str(fallback), run('', 'finder',
          prepare=lambda *paths: finder_runtime(*paths, fallback=fallback)), ('fallback' if fallback else 'alert', []))
def official_candidates(root, home, support, agent, official, release, *, case):
    import shutil
    alternate = root / 'StoreMusic.app'
    if case in ['alternate', 'duplicate', 'wrong-id']:
        shutil.copytree(official, alternate)
    if case in ['alternate', 'missing', 'wrong-id']:
        shutil.rmtree(official)
    if case == 'wrong-id':
        write(alternate / 'Contents/Info.plist', plistlib.dumps({'CFBundleIdentifier': 'fixture.other'}).decode())

for case, expected in [('alternate', 'open'), ('duplicate', 'alert'), ('missing', 'alert'), ('wrong-id', 'alert')]:
    check('I37 Finder 宿主人选 ' + case, run('running', 'finder',
          prepare=lambda *paths: official_candidates(*paths, case=case)), (expected, []))
def install_node_path():
    root = Path(tempfile.mkdtemp(dir=work))
    write(root / 'relative/node', '#!/bin/sh\nexit 0\n', True)
    (root / 'directory/node').mkdir(parents=True)
    absolute = root / 'absolute'
    write(absolute / 'node', '#!/bin/sh\nexit 0\n', True)
    script = (src.parent / 'Install.command').read_text()
    start = script.index("runtime=''")
    end = script.index('# 专用运行环境', start)
    text = script[start:end] + '\nprint -r -- "$runtime"'
    result = subprocess.run(['/bin/zsh', '-c', text], cwd=root,
                            env={'PATH': f'relative:{root / "directory"}:{absolute}'},
                            text=True, capture_output=True, check=True, timeout=15)
    return result.stdout.strip() == str(absolute / 'node')

check('M13 安装运行时跳过相对路径与目录', install_node_path(), True)
sys.exit(bool(failures))
