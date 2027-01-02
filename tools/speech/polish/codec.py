"""MORAI-Polish aligned generation. Only Python stdlib is required for tokenisation."""
import re

MARKS = ("", "，", "。", "？", "！", "、", "：", "；", "。\n", "？\n", "！\n")
NORMAL = {",": "，", ".": "。", "?": "？", "!": "！", ":": "：", ";": "；"}
LEX = re.compile(r"[a-zA-Z0-9_]+(?:[.\-+][a-zA-Z0-9_]+)*(?:[+]{1,2}|[%％])?|[^\s]|\n")
BLANK, DELETE = "<copy>", "<delete>"


def split(text):
    words, marks = [], []
    for part in LEX.findall(text):
        item = NORMAL.get(part, part)
        if item == "\n":
            if words:
                marks[-1] = {"？": "？\n", "！": "！\n"}.get(marks[-1], "。\n")
        elif item in MARKS:
            if words:
                marks[-1] = item
        else:
            words.append(item)
            marks.append("")
    return words, marks


def kind(word):
    if word[0].isascii() and word[0].isalnum():
        return "<num>" if word[0].isdigit() else "<latin>"
    return word


def features(words, marks, vocab):
    return [vocab.get(kind(x), 1) for x in words], [MARKS.index(x) for x in marks]


def render(words, marks):
    pieces = []
    for word, mark in zip(words, marks):
        if not word:
            continue
        if pieces:
            prev = pieces[-1][-1]
            if (prev.isascii() and prev.isalnum() or prev in "%+") and word[0].isalnum() or (
                word[0].isascii() and word[0].isalnum() and prev.isalnum()
            ):
                pieces.append(" ")
        pieces.append(word + mark)
    return "".join(pieces).strip()
