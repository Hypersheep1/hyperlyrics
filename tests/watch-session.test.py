"""[INPUT]: 读取 watch-player.swift 和 watch-session-fixture.swift.in。
[OUTPUT]: 编译与运行隔离的 Watcher 场景。参数指向 scratchpad 中的工作目录。
[POS]: 保留产品状态逻辑。替换系统事件、进程和时钟。
[PROTOCOL]: Update this header on change, then check AGENTS.md
"""
from pathlib import Path
import re
import subprocess
import sys

tests = Path(__file__).resolve().parent
work = Path(sys.argv[1]).resolve()
work.mkdir(parents=True, exist_ok=True)
source = (tests.parent / 'src/watch-player.swift').read_text().split('\nlet args = CommandLine.arguments')[0]
source = source.replace('import AppKit', 'import Foundation')
source = source.replace('= Date()', '= Sim.now').replace('Date().timeIntervalSince', 'Sim.now.timeIntervalSince').replace('ContinuousClock', 'SimClock')
source = source.replace('DispatchQueue.main.asyncAfter(deadline: .now() + 20)', 'Sim.after(20)')
source = source.replace('Timer.scheduledTimer(withTimeInterval:', 'Sim.timer(withTimeInterval:')
source = source.replace('DispatchQueue.main.async {', 'Sim.enqueue {').replace('updateQueue.async {', 'Sim.background {')
source = re.sub(r'\bsignal\(', 'Sim.ignore(', source)
source = source.replace('DispatchSourceSignal', 'SimSignal').replace('DispatchSource.makeSignalSource', 'Sim.makeSignalSource')
start = source.index('        let domain = Updater.bundleID')
end = source.index('\n    }', start)
source = source[:start] + '        return Sim.auto' + source[end:]
source = source.replace('worker: Process?', 'worker: SimProcess?').replace('let child = Process()', 'let child = SimProcess()')
main = work / 'main.swift'
main.write_text(source + '\n' + (tests / 'watch-session-fixture.swift.in').read_text())
binary = work / 'watch-session'
subprocess.run(['xcrun', 'swiftc', '-swift-version', '5', '-module-cache-path',
                str(work / 'modules'), str(main), '-o', str(binary)], check=True)

session_cases = {
    'W01 cold': '123', 'W02 snapshot': '123 existing', 'W03 impostor': '',
    'W04 other-path': '', 'W05 terminated': '', 'W06 old-repeat': '123',
    'W07 switch': '123,456', 'W08 busy': '123', 'W09 early-fail': '123,456',
    'W10 late': '123', 'A01 same-pid': '123,123', 'A01 reopened': '123',
    '05 attacher': '/fixture/attach-player --watch-pid 123 --update-check',
    'A01 reopened-reused': '123,456', 'A01 failed-same': '123', 'A01 success-same': '123',
}
update_cases = {
    'W11 manual-off': '', 'W12 first': '20', 'W13 six-hours': '20,21620',
    'W14 retry': '20,1820', 'W15 no-worker-exit': '1', 'W16 worker-exit': '1',
    'W17 busy-apply': '0', 'W18 timer-fallback': '1', 'W19 ready-on-boot': '1',
    '21 reopened-before-apply': '0,1', '21 unrelated-exit': '0',
    '21 duplicate-exit': '1', '21 still-has-worker': '0,1',
    '22 manual-replaces-deadline': '20,100,21700', '22 manual-off-then-enable': '30,1830',
    'H2 no-updater-signal': 'ignored,readonly', 'H2 updater-signal': 'ignored,enabled',
    '22 no-overlap': '60,21620', '22 catch-up-once': '20,50000',
}
cases = {**session_cases, **(update_cases if '--updates' in sys.argv else {})}
failed = 0
for case, expected in cases.items():
    result = subprocess.run([str(binary), case.split()[1]], check=True, capture_output=True, text=True, timeout=15)
    actual = result.stdout.strip().removeprefix('RESULT=')
    ok = actual == expected
    failed += not ok
    print(f'{case} {"PASS" if ok else "FAIL"} expected={expected!r} actual={actual!r}')
sys.exit(bool(failed))
