import XCTest

final class Scroll: XCTestCase {
    func say(_ word: String) {
        var r = URLRequest(url: URL(string: "http://localhost:8099/say")!)
        r.httpMethod = "POST"
        r.httpBody = word.data(using: .utf8)
        let done = expectation(description: word)
        URLSession.shared.dataTask(with: r) { _, _, _ in done.fulfill() }.resume()
        wait(for: [done], timeout: 10)
    }
    func drag(_ app: XCUIApplication, _ from: CGFloat, _ to: CGFloat, _ v: CGFloat, dx: CGFloat = 0, hold: Double = 0) {
        let a = app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: from))
        let b = app.coordinate(withNormalizedOffset: CGVector(dx: 0.5 + dx, dy: to))
        a.press(forDuration: 0.02, thenDragTo: b, withVelocity: XCUIGestureVelocity(v), thenHoldForDuration: hold)
    }
    /// A finger from one height to others, each reached over so many seconds.
    func finger(_ at: Double, _ from: Double, _ to: [(Double, Double)]) -> [[NSNumber]] {
        var path: [[NSNumber]] = [[NSNumber(value: at), 200, NSNumber(value: from)]]
        var (time, y) = (at, from)
        for (end, takes) in to {
            let steps = max(1, Int(takes * 60))
            for i in 1...steps {
                path.append([NSNumber(value: time + takes * Double(i) / Double(steps)), 200, NSNumber(value: y + (end - y) * Double(i) / Double(steps))])
            }
            (time, y) = (time + takes, end)
        }
        return path
    }
    func flick(_ at: Double, up: Bool = true) -> [[NSNumber]] {
        up ? finger(at, 620, [(300, 0.13)]) : finger(at, 300, [(640, 0.13)])
    }
    func home() {
        fingers((0..<7).map { flick(Double($0) * 0.3, up: false) })
        sleep(4)
    }
    /// Until the page says that its posts are there.
    func ready() {
        for _ in 0..<90 {
            var there = false
            let done = expectation(description: "ready")
            URLSession.shared.dataTask(with: URL(string: "http://localhost:8099/ready")!) { data, _, _ in
                there = data.map { String(decoding: $0, as: UTF8.self) } == "yes"
                done.fulfill()
            }.resume()
            wait(for: [done], timeout: 30)
            if there { return }
            sleep(1)
        }
    }
    func scroll(_ app: XCUIApplication) {
        ready()
        sleep(2)
        say("rest")
        sleep(14)
        say("up slowly")
        for _ in 1...4 {
            fingers([finger(0, 350, [(480, 0.25)])])
            usleep(1_600_000)
        }
        for turn in 1...3 {
            say("down \(turn)")
            fingers([flick(0), flick(0.7)])
            usleep(3_500_000)
            say("up \(turn)")
            fingers((0..<3).map { flick(Double($0) * 0.55, up: false) })
            usleep(4_500_000)
        }
        say("end")
    }
    override func setUp() {
        continueAfterFailure = true
        // A page is never idle, and each gesture would wait a minute for it.
        guard let process = NSClassFromString("XCUIApplicationProcess") else { return say("no process class") }
        let one: @convention(block) (AnyObject, Bool) -> Void = { _, _ in }
        let two: @convention(block) (AnyObject, Bool, Bool) -> Void = { _, _, _ in }
        for (name, block) in [("waitForQuiescenceIncludingAnimationsIdle:", one as Any), ("waitForQuiescenceIncludingAnimationsIdle:isPreEvent:", two as Any)] {
            guard let method = class_getInstanceMethod(process, NSSelectorFromString(name)) else { continue }
            method_setImplementation(method, imp_implementationWithBlock(block))
            say("no waiting: \(name)")
        }
    }
    func testHost() {
        for look in ["r500", "r500"] {
            let app = XCUIApplication()
            app.launchEnvironment["LOOK"] = look
            app.launch()
            say("LOOK \(look)")
            scroll(app)
            app.terminate()
        }
    }
}
