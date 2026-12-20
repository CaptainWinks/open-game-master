# Winks fork: resolve the one merge conflict the daily upstream sync keeps
# hitting. scripts/name-lookups.json holds one line per file and kind; the
# fork adds a few "winks fork:" entries to some lines, and every time upstream
# changes such a line git stops on it. For each conflict block this takes
# upstream's lines and puts back each fork entry ours had (text starting
# "winks fork:") right after the entry it followed in ours. Anything else in
# a block (a line only one side has, a fork entry missing on a line upstream
# dropped) fails, so the sync still asks for a hand merge.
#
# Usage: python3 scripts/winks-resolve-lookups.py scripts/name-lookups.json
import json
import re
import sys

FORK = "winks fork:"


def parse(line):
    m = re.match(r'^(\s*)("[^"]+"): (\[.*\])(,?)$', line)
    if not m:
        raise SystemExit(f"unexpected line: {line[:120]}")
    return m.group(1), m.group(2), json.loads(m.group(3)), m.group(4)


def merge_line(ours_line, theirs_line):
    _, key_o, ours, _ = parse(ours_line)
    indent, key, theirs, comma = parse(theirs_line)
    if key_o != key:
        raise SystemExit(f"lines differ in key: {key_o} vs {key}")
    out = list(theirs)
    for i, entry in enumerate(ours):
        if not (isinstance(entry[-1], str) and entry[-1].startswith(FORK)) or entry in out:
            continue
        before = ours[i - 1] if i else None
        at = out.index(before) + 1 if before in out else len(out)
        out.insert(at, entry)
    return f"{indent}{key}: {json.dumps(out, ensure_ascii=False, separators=(',', ':'))}{comma}"


def main(path):
    raw = open(path, encoding="utf-8", newline="").read()
    nl = "\r\n" if "\r\n" in raw else "\n"
    lines = raw.replace("\r\n", "\n").split("\n")
    out, i, blocks = [], 0, 0
    while i < len(lines):
        if not lines[i].startswith("<<<<<<< "):
            out.append(lines[i])
            i += 1
            continue
        mid = lines.index("=======", i)
        end = next(j for j in range(mid, len(lines)) if lines[j].startswith(">>>>>>> "))
        ours, theirs = lines[i + 1 : mid], lines[mid + 1 : end]
        if len(ours) != len(theirs):
            raise SystemExit("a conflict block adds or drops lines: hand merge")
        out.extend(merge_line(o, t) for o, t in zip(ours, theirs))
        blocks += 1
        i = end + 1
    text = "\n".join(out)
    json.loads(text)
    open(path, "w", encoding="utf-8", newline="").write(text.replace("\n", nl))
    print(f"resolved {blocks} block(s) in {path}")


if __name__ == "__main__":
    main(sys.argv[1])
