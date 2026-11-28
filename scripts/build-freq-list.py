#!/usr/bin/env python3
"""Gera a lista de frequência de um idioma para o langcoach.

Escreve as N palavras alfabéticas mais frequentes do idioma, uma por linha, da
mais para a menos frequente, em `plugins/langcoach/data/<idioma>-freq.txt`.
O langcoach usa a lista para ordenar candidatos de ortografia (src/freq.mjs).

Fonte: wordfreq (https://github.com/rspeer/wordfreq, Apache-2.0).

Uso:
    uv run --with wordfreq scripts/build-freq-list.py [idioma] [n]

`idioma` é um código do wordfreq (en, pt, de, es, fr, it, ...); `n` default 20000.

Exit codes:
    0  ok
    2  uso inválido (código de idioma desconhecido pelo wordfreq)
    3  dependência ausente (rode via `uv run --with wordfreq`)
"""

import sys
from pathlib import Path

DEFAULT_LANG = "en"
DEFAULT_N = 20000
MIN_LEN = 2
OUT_DIR = Path(__file__).resolve().parent.parent / "plugins" / "langcoach" / "data"


def main() -> int:
    lang = sys.argv[1] if len(sys.argv) > 1 else DEFAULT_LANG
    n = int(sys.argv[2]) if len(sys.argv) > 2 else DEFAULT_N
    try:
        from wordfreq import top_n_list
    except ImportError:
        print("wordfreq ausente: rode com `uv run --with wordfreq`", file=sys.stderr)
        return 3
    try:
        ranked = top_n_list(lang, n * 3, wordlist="best")
    except KeyError:
        print(f"idioma desconhecido pelo wordfreq: {lang}", file=sys.stderr)
        return 2
    words = [w.lower() for w in ranked if w.isalpha() and len(w) >= MIN_LEN][:n]
    out = OUT_DIR / f"{lang}-freq.txt"
    out.write_text("\n".join(words) + "\n", encoding="utf-8")
    print(f"{out} · {len(words)} palavras (wordfreq, {lang}, top {n})")
    return 0


if __name__ == "__main__":
    sys.exit(main())
