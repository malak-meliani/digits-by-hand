# Digits by Hand: handwritten digit collection app (Lab 8, Part II)

**Live:** <https://malak-meliani.github.io/digits-by-hand/> (share this) · round 2 test set: <https://malak-meliani.github.io/digits-by-hand/?c=test2> · team console: <https://malak-meliani.github.io/digits-by-hand/admin.html>

This is a static website with no login. Anyone can open the link, choose their writing hand and write the digits 0 to 9. Your team then reviews the drawings and exports them as a ZIP that the notebook can read directly.

- **Free stack:** plain HTML/CSS/JS (no build step) and a **Supabase** database on the free tier. You can host the site for free on GitHub Pages, Netlify or Cloudflare Pages.
- **8 languages:** English, Español, Français, Deutsch, Português, Italiano, العربية (right-to-left), 中文. Light and dark mode. Works on phones, tablets and desktops.
- **Export:** `dataset_groupX/0..9/*.png`, the same layout as Step 2 and `load_digit_folder()` in the notebook. You also get `metadata.csv`, a NumPy `.npz` per round, and optional raw pen strokes.

```
Digits/
├── index.html            contributor app (share this link)
├── admin.html            review + export console (passphrase protected)
├── css/  js/             styles and code (js/config.js = the only file to edit)
├── supabase/schema.sql   database: table, security rules, admin functions
├── tools/export_dataset.py   optional command-line export
├── og-image.png  favicon.svg
```

## How the app follows Step 2 of the lab

| Step 2 requirement | In the app |
|---|---|
| Each person writes the digits 0–9 | Guided flow: 0 → 9, one big box per digit, with a progress strip |
| Multiple styles encouraged | After a set, "Write another set" shows a style tip for each digit (a crossed 7, a 1 with a base, an open 4…) |
| Processed into individual images (cropped and normalized) | Each digit is saved on its own as a 280×280 PNG, black ink on white, like a scanned box. The export can also give MNIST-style 28×28 images, made with the same steps as `preprocess_digit()`: crop → longest side 20 px → centre of mass |
| Labels correct and verified | The label is the digit the person was asked to write (like the grid position on paper). The writer checks all 10 before sending, then the team approves or rejects every image in `admin.html`. Rejected images are never exported |
| Structured folders `dataset_groupX/0 … 9/` | ZIP or script output: `dataset_groupX/<digit>/<writer>_<digit>_s<set>.png` |
| ~20 images per class | Each set gives 1 image per class, so the classes stay balanced. The admin chart shows each class against the goal of 20 |
| 2nd independent test set (Step 6) | Share `…/?c=test2`. Those drawings go to `dataset_groupX_test2/`. The export can drop people who already wrote in round 1 |
| Report 3.2 (statistics, biases) | The admin page shows counts per class, handedness (left or right) and input device (finger, stylus or mouse) |

Metadata stored with each digit: handedness (left or right, required), input device (detected automatically), interface language, drawing time and the raw pen strokes. No names, emails or accounts. (The database still has `age_range` and `country` columns from the first version; the app no longer fills them.)

## Setup (about 10 minutes)

### 1. Create the free database
1. Create an account at <https://supabase.com> and click **New project**. The Free plan is enough. Pick a region close to your audience.
2. Open **SQL Editor → New query** and paste the whole content of `supabase/schema.sql`.
3. **In the SQL Editor, at the bottom of the pasted text, replace `CHANGE-ME-to-a-long-secret-passphrase`** with your own long passphrase. This is the admin password for review and export. Then click **Run**. Change it in the editor only, not in `schema.sql` itself: the file is public if the code is on GitHub. The placeholder never works as a passphrase, so forgetting this step locks the admin page instead of opening it.

### 2. Connect the site
Open **Project Settings → API Keys** (or the **Connect** button) and copy:
- the **Project URL** (`https://xxxx.supabase.co`)
- the **anon public** key (`eyJ…`) or the **publishable** key (`sb_publishable_…`)

Paste them into `js/config.js`:
```js
SUPABASE_URL: 'https://xxxx.supabase.co',
SUPABASE_KEY: 'sb_publishable_xxx',
```
This key is meant to be public. The database rules only let visitors **add** drawings. They cannot read, change or delete anything. **Never** put the `service_role` / secret key in this file.

Until you fill these values, the app runs in **demo mode**: drawings are kept only in your own browser, so you can test everything first.

### 3. Test locally
ES modules don't load from `file://`, so start a tiny server in the `Digits` folder:
```
python -m http.server 8000
```
Then open <http://localhost:8000> (the app) and <http://localhost:8000/admin.html> (the console).

### 4. Put it online (free)
- **Netlify Drop** (easiest): open <https://app.netlify.com/drop> and drag the `Digits` folder onto the page.
- **GitHub Pages:** push the `Digits` folder to a repository, then go to Settings → Pages → Deploy from branch.
- **Cloudflare Pages / Vercel:** import the folder as a static site (no build command).

Then, in `index.html`, change `<meta property="og:image" content="og-image.png">` to the **full** URL (for example `https://your-site.netlify.app/og-image.png`). Reddit and Discord previews need an absolute URL.

## Collecting

- **Round 1 (dataset 1):** share the normal link.
- **Round 2 (independent test set, Step 6):** share `https://your-site/?c=test2` later, after retraining.
- Before posting on Reddit, check each subreddit's rules. r/SampleSize, for example, is made for data collection.

## Reviewing and exporting

Open `https://your-site/admin.html` and enter your passphrase.

1. **Review:** click images to select them (Shift-click selects a range). Then **Approve** or **Reject**, or use the keys `A` / `R` / `P`.
   - **By digit** puts all the 7s together, so a wrong label stands out.
   - **By writer** shows each person's full set, so you can reject a spammer's whole set at once.
2. **Export:** choose the rounds, approved only or approved + pending, and the image style. Then click **Download ZIP**:

```
dataset_groupX/0/w001_0_s1.png …  dataset_groupX/9/…
dataset_groupX_test2/0/… 9/…
dataset_groupX.npz          X (N,28,28) uint8, y, writer, set_index, handedness, filenames
dataset_groupX_test2.npz
metadata.csv                one row per image
strokes.jsonl               (optional) raw pen trajectories
README.txt                  counts per class, how to load
```

Extract the ZIP next to the notebook (`Lab-8/`). `DATASET1_DIR = "dataset_groupX"` and `DATASET2_DIR = "dataset_groupX_test2"` then work as they are.

**From the command line instead** (writes the same folders and `metadata.csv`). Run it from the `Lab-8` folder:
```
python Digits/tools/export_dataset.py --pass "your admin passphrase"
```

> **Tip for an honest evaluation:** the notebook splits dataset 1 into train/test image by image, so the same person can end up in both halves. That makes "New test (1)" look better than it is. The `.npz` contains a `writer` array, so you can split by writer with `GroupShuffleSplit` (see `README.txt` inside the ZIP).

## Good to know

- **Free tier limits:** each digit is about 10 KB, so the 500 MB free database holds around 40,000 digits. A free Supabase project **pauses after 7 days without activity**. Open the dashboard to restore it.
- **Difference from paper:** the lab protocol talks about paper and photos. This app collects digits drawn on a screen, and the `input_device` column records whether each one was drawn with a finger, stylus or mouse. Mention this in your report as an acquisition factor and possible domain shift. You can still add your own paper photos to the same `dataset_groupX/<digit>/` folders.
- **Spam:** visitors can only insert rows, and their size is limited. Anything odd is handled by review: rejected images are never exported.
- **Customize:** app name, rounds, export folder names and footer are in `js/config.js`. Translations are in `js/i18n.js`. Copy the `en` block to add a language.
