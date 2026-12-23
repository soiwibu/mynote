// mouse.swift bounds [app] | drag x1 y1 x2 y2 [app] (prints where the window is on the way) | double x y | key-fullscreen
import Cocoa
let a = CommandLine.arguments
func post(_ t: CGEventType, _ p: CGPoint, _ clicks: Int64 = 1) {
  let e = CGEvent(mouseEventSource: nil, mouseType: t, mouseCursorPosition: p, mouseButton: .left)!
  e.setIntegerValueField(.mouseEventClickState, value: clicks); e.post(tap: .cghidEventTap); usleep(30000)
}
func window(_ app: String) -> ([String: Any], [String: Any]) {
  let l = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as! [[String: Any]]
  let w = l.first { ($0["kCGWindowOwnerName"] as? String) == app && ($0["kCGWindowLayer"] as? Int) == 0 }!
  return (w, w["kCGWindowBounds"] as! [String: Any])
}
func pt(_ i: Int) -> CGPoint { CGPoint(x: Double(a[i])!, y: Double(a[i + 1])!) }
switch a[1] {
case "bounds":
  let (w, b) = window(a.count > 2 ? a[2] : "MyNote")
  print("{\"id\":\(w["kCGWindowNumber"]!),\"x\":\(b["X"]!),\"y\":\(b["Y"]!),\"w\":\(b["Width"]!),\"h\":\(b["Height"]!)}")
case "drag":
  let p = pt(2), q = pt(4); post(.mouseMoved, p); post(.leftMouseDown, p)
  for i in 1...20 { let f = Double(i) / 20; post(.leftMouseDragged, CGPoint(x: p.x + (q.x - p.x) * f, y: p.y + (q.y - p.y) * f)); if i % 4 == 0 { let b = window(a.count > 6 ? a[6] : "MyNote").1; print("\(b["X"]!),\(b["Y"]!)", terminator: " ") } }
  usleep(200000); post(.leftMouseUp, q)
case "double":
  let p = pt(2); post(.mouseMoved, p); post(.leftMouseDown, p); post(.leftMouseUp, p); post(.leftMouseDown, p, 2); post(.leftMouseUp, p, 2)
default: // control + command + F
  for down in [true, false] { let e = CGEvent(keyboardEventSource: nil, virtualKey: 3, keyDown: down)!; e.flags = [.maskControl, .maskCommand]; e.post(tap: .cghidEventTap); usleep(50000) }
}
