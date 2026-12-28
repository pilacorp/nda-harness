def normalize_label(value: str) -> str:
    """Return a lowercase label with collapsed internal whitespace."""
    return " ".join(value.strip().lower().split())
