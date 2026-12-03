"""
Download the collected digits from Supabase into the folder layout used by the
Lab 8 notebook (no extra packages needed, Python 3.8+):

    dataset_groupX/0/*.png ... dataset_groupX/9/*.png
    dataset_groupX_test2/0/*.png ...
    metadata.csv

Usage (from the Lab-8 folder, next to the notebook):

    python Digits/tools/export_dataset.py --pass "your admin passphrase"

Options:
    --out DIR            where to write (default: current folder)
    --include-pending    also export images not reviewed yet (default: approved only)
    --keep-overlap       keep writers of a later round who also wrote in an earlier one
    --url / --key        Supabase URL and anon/publishable key
                         (default: read from Digits/js/config.js)

The passphrase can also be given with the environment variable DIGITS_ADMIN_PASS.
The admin web page (admin.html) can produce the same ZIP plus a NumPy .npz file.
"""
import argparse
import base64
import csv
import json
import os
import re
import sys
import urllib.error
import urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
CONFIG_JS = os.path.join(HERE, "..", "js", "config.js")


def read_config():
    try:
        text = open(CONFIG_JS, encoding="utf-8").read()
    except OSError:
        return {}
    cfg = {}
    for key in ("SUPABASE_URL", "SUPABASE_KEY"):
        m = re.search(key + r"\s*:\s*'([^']*)'", text)
        if m:
            cfg[key] = m.group(1)
    m = re.search(r"CAMPAIGNS\s*:\s*\[([^\]]*)\]", text)
    cfg["CAMPAIGNS"] = re.findall(r"'([^']+)'", m.group(1)) if m else ["round1", "test2"]
    m = re.search(r"EXPORT_FOLDERS\s*:\s*\{([^}]*)\}", text, re.S)
    cfg["EXPORT_FOLDERS"] = dict(re.findall(r"(\w+)\s*:\s*'([^']+)'", m.group(1))) if m else {}
    return cfg


def rpc(url, key, fn, payload):
    headers = {"Content-Type": "application/json", "apikey": key}
    if key.startswith("eyJ"):  # legacy anon key (JWT)
        headers["Authorization"] = "Bearer " + key
    req = urllib.request.Request(url.rstrip("/") + "/rest/v1/rpc/" + fn,
                                 data=json.dumps(payload).encode(), headers=headers, method="POST")
    try:
        with urllib.request.urlopen(req, timeout=120) as r:
            return json.loads(r.read() or b"null")
    except urllib.error.HTTPError as e:
        body = e.read().decode(errors="replace")
        try:
            body = json.loads(body).get("message", body)
        except ValueError:
            pass
        sys.exit(f"Supabase error {e.code}: {body}")


def main():
    cfg = read_config()
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--pass", dest="passphrase", default=os.environ.get("DIGITS_ADMIN_PASS"))
    ap.add_argument("--url", default=cfg.get("SUPABASE_URL"))
    ap.add_argument("--key", default=cfg.get("SUPABASE_KEY"))
    ap.add_argument("--out", default=".")
    ap.add_argument("--include-pending", action="store_true")
    ap.add_argument("--keep-overlap", action="store_true")
    a = ap.parse_args()
    if not a.passphrase:
        sys.exit("Give the admin passphrase with --pass or DIGITS_ADMIN_PASS.")
    if not a.url or "YOUR-" in a.url or not a.key or "YOUR-" in a.key:
        sys.exit("Set SUPABASE_URL and SUPABASE_KEY in Digits/js/config.js (or use --url and --key).")

    # 1) download everything, page by page
    rows, after, after_id = [], None, None
    while True:
        page = rpc(a.url, a.key, "admin_list_samples", {
            "p_pass": a.passphrase, "p_after": after, "p_after_id": after_id, "p_limit": 500, "p_strokes": False})
        rows += page
        print(f"\rdownloaded {len(rows)} images", end="")
        if len(page) < 500:
            break
        after, after_id = page[-1]["created_at"], page[-1]["id"]
    print()

    # 2) keep approved (and pending if asked); never rejected
    statuses = {"approved", "pending"} if a.include_pending else {"approved"}
    rows = [r for r in rows if r["status"] in statuses]

    # 3) independent rounds: drop writers of a later round who already wrote in an earlier one
    order = {c: i for i, c in enumerate(cfg.get("CAMPAIGNS", []))}
    if not a.keep_overlap:
        first = {}
        for r in rows:
            o = order.get(r["campaign"], 999)
            first[r["writer_id"]] = min(first.get(r["writer_id"], o), o)
        before = len(rows)
        rows = [r for r in rows if order.get(r["campaign"], 999) == first[r["writer_id"]]]
        if before != len(rows):
            print(f"dropped {before - len(rows)} images from writers already present in an earlier round")

    if not rows:
        sys.exit("Nothing to export (no approved image yet? review them in admin.html or use --include-pending).")

    # 4) write <folder>/<digit>/<writer>_<digit>_s<set>.png + metadata.csv
    rows.sort(key=lambda r: (r["created_at"], r["digit"]))
    names, used, meta = {}, set(), []
    folders = cfg.get("EXPORT_FOLDERS", {})
    for r in rows:
        w = names.setdefault(r["writer_id"], "w%03d" % (len(names) + 1))
        folder = folders.get(r["campaign"], "dataset_" + r["campaign"])
        base = f"{w}_{r['digit']}_s{r['set_index']}"
        rel = f"{folder}/{r['digit']}/{base}.png"
        k = 2
        while rel in used:
            rel = f"{folder}/{r['digit']}/{base}_{k}.png"
            k += 1
        used.add(rel)
        path = os.path.join(a.out, *rel.split("/"))
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(path, "wb") as f:
            f.write(base64.b64decode(r["image_png"].split(",", 1)[1]))
        meta.append([rel, folder, r["campaign"], r["digit"], w, r["writer_id"], r["set_index"], r["handedness"],
                     r.get("age_range") or "", r.get("country") or "", r.get("input_device") or "",
                     r.get("ui_lang") or "", r.get("draw_ms") or "", r["status"], r["created_at"], r["id"]])

    with open(os.path.join(a.out, "metadata.csv"), "w", newline="", encoding="utf-8") as f:
        wr = csv.writer(f)
        wr.writerow(["file", "folder", "campaign", "digit", "writer", "writer_id", "set_index", "handedness",
                     "age_range", "country", "input_device", "ui_lang", "draw_ms", "status", "created_at", "id"])
        wr.writerows(meta)

    for folder in sorted({m[1] for m in meta}):
        counts = [sum(1 for m in meta if m[1] == folder and m[3] == d) for d in range(10)]
        print(f"{folder}/  {sum(counts)} images | per class 0-9: {counts}")
    print("metadata.csv written. Done.")


if __name__ == "__main__":
    main()
