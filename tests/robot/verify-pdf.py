import sys

from pypdf import PdfReader


reader = PdfReader(sys.argv[1], strict=True)
assert len(reader.pages) > 0
text = " ".join(page.extract_text() for page in reader.pages)
assert "ROBOT_EDIT_SENTINEL" in text, text
assert "BASELINE_TOKEN" in text, text
print(f"Parsed {len(reader.pages)} page(s) and verified original and unsaved text.")
