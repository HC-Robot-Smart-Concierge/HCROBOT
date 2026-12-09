from unicodedata import normalize


def normalized_name(name: str) -> str:
    return normalize("NFC", name.strip()).casefold()
