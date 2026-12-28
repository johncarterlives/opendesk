import SwiftUI

/// Which way people's text reads, whatever the language of the app: its first letter decides,
/// as `dir="auto"` does on the web.
enum TextDirection {
    /// Lines in a row that read the same way.
    struct Run: Equatable {
        var text: AttributedString
        var rightToLeft: Bool
        /// Whether an empty line stood before it.
        var afterGap: Bool
    }

    /// Whether `text` reads right to left; nil when it has no letters, such as a number.
    static func rightToLeft(_ text: some StringProtocol) -> Bool? {
        for scalar in text.unicodeScalars {
            if scalar.value == 0x200E { return false }
            if isRightToLeft(scalar) { return true }
            if scalar.properties.isAlphabetic { return false }
        }
        return nil
    }

    /// The text cut where its direction changes: one run for text that reads one way. A line
    /// without letters stays with the lines before it, and a list reads as its first item does.
    static func runs(_ text: AttributedString) -> [Run] {
        guard text.unicodeScalars.contains(where: isRightToLeft) else {
            return [Run(text: text, rightToLeft: false, afterGap: false)]
        }
        var runs: [(range: Range<AttributedString.Index>, rightToLeft: Bool?, afterGap: Bool)] = []
        var gap = false
        var inList = false
        for line in text.characters.split(separator: "\n", omittingEmptySubsequences: false) {
            let words = String(line)
            guard words.contains(where: { !$0.isWhitespace }) else {
                gap = true
                continue
            }
            let item = words.prefixMatch(of: #/\s*(?:[•\-*]|\d{1,4}[.)])\s/#) != nil
            let direction = rightToLeft(words)
            let range = line.startIndex ..< line.endIndex
            if let last = runs.last, direction == nil || last.rightToLeft == nil || direction == last.rightToLeft || (item && inList) {
                runs[runs.count - 1].range = last.range.lowerBound ..< range.upperBound
                runs[runs.count - 1].rightToLeft = last.rightToLeft ?? direction
            } else {
                runs.append((range, direction, gap))
            }
            gap = false
            inList = item
        }
        return runs.map { Run(text: AttributedString(text[$0.range]), rightToLeft: $0.rightToLeft ?? false, afterGap: $0.afterGap) }
    }

    /// A letter of a right-to-left script (Hebrew, Arabic, Syriac, Thaana and the like), or the mark that says so.
    private static func isRightToLeft(_ scalar: Unicode.Scalar) -> Bool {
        switch scalar.value {
        case 0x200F, 0x061C: true
        case 0x0590 ... 0x08FF, 0xFB1D ... 0xFDFF, 0xFE70 ... 0xFEFE, 0x10800 ... 0x10FFF, 0x1E800 ... 0x1EFFF: scalar.properties.isAlphabetic
        default: false
        }
    }
}

/// What a person wrote, over the full width: Hebrew and Arabic lines from the right, the
/// others from the left. Font, colour and selection come from around it.
struct DirectionalText: View {
    let text: AttributedString
    var lineSpacing: CGFloat = 0
    /// Between runs an empty line parted, about the height of that line.
    var gap: CGFloat = 22

    init(_ text: AttributedString, lineSpacing: CGFloat = 0, gap: CGFloat = 22) {
        self.text = text
        self.lineSpacing = lineSpacing
        self.gap = gap
    }

    init(_ text: String, lineSpacing: CGFloat = 0, gap: CGFloat = 22) {
        self.init(AttributedString(text), lineSpacing: lineSpacing, gap: gap)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            ForEach(Array(TextDirection.runs(text).enumerated()), id: \.offset) { index, run in
                Text(run.text)
                    .lineSpacing(lineSpacing)
                    .fixedSize(horizontal: false, vertical: true)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .readingDirection(rightToLeft: run.rightToLeft)
                    .padding(.top, index == 0 ? 0 : run.afterGap ? gap : lineSpacing)
            }
        }
    }
}

extension View {
    /// Lays the view out the way `text` reads: right-to-left text starts at the right edge,
    /// with its bullets and bars on that side.
    func readingDirection(of text: String) -> some View {
        readingDirection(rightToLeft: TextDirection.rightToLeft(text) ?? false)
    }

    func readingDirection(rightToLeft: Bool) -> some View {
        frame(maxWidth: rightToLeft ? .infinity : nil, alignment: .leading)
            .writingDirection(strategy: rightToLeft ? .layoutBased : .default)
            .environment(\.layoutDirection, rightToLeft ? .rightToLeft : .leftToRight)
    }

    /// For a subject or a preview beside a row's icons: it stays there, and when it wraps its
    /// lines start on the side it reads from.
    func alignsByWritingDirection() -> some View {
        multilineTextAlignment(strategy: .writingDirectionBased)
    }
}
