// Проверка кодирования ссылки в расширении: swiftc share/ShareViewController.swift test/share-selftest/main.swift
import Foundation
let cases = [
  "https://www.youtube.com/watch?v=jNQXAC9IVRw&list=PLabc_123&t=42s",
  "https://youtu.be/jNQXAC9IVRw?si=Xy-z=&index=3",
  "https://vk.com/video?q=привет мир#frag",
]
for c in cases {
  let u = URL(string: c) ?? URL(string: c.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed)!)!
  print(ShareLink.target(for: u)!.absoluteString)
}
print(ShareLink.webURLs(in: "Смотри https://www.youtube.com/watch?v=jNQXAC9IVRw и ещё youtu.be/abc").map(\.absoluteString))
