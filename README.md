# Flat Ledger

A shared expense book for a flat of 4–6 people. Log purchases and advances, see who owes whom, and settle up in the fewest payments. Nobody needs to log in: the data lives in a Google Sheet owned by one person, and the website is free on GitHub Pages.

## One-time setup (about 15 minutes, done by one person)

### 1. Make the Google Sheet and its backend
1. Go to <https://sheets.new> and name the sheet **Flat Ledger**.
2. In the menu, open **Extensions → Apps Script**.
3. Delete the code that's already there, then paste in everything from [`apps-script/Code.gs`](apps-script/Code.gs).
4. Optional: put a flat PIN on line 9, for example `const FLAT_PIN = "4521";`. Everyone types it once on their phone. Leave it as `""` for no PIN.
5. Click **Save** (the disk icon).
6. Click **Deploy → New deployment**. Click the gear next to "Select type" and choose **Web app**.
   - Execute as: **Me**
   - Who has access: **Anyone**
7. Click **Deploy**, then **Authorize access** and pick your Google account.
   Google will warn that the app isn't verified. That's normal for your own script: click **Advanced → Go to Untitled project (unsafe) → Allow**.
8. Copy the **Web app URL**. It ends in `/exec`.

### 2. Connect the website
Open `config.js` and paste the URL between the quotes:

```js
window.FLAT_LEDGER_API = "https://script.google.com/macros/s/AKfy..../exec";
```

### 3. Put it online with GitHub Pages
1. Create a new repository on GitHub, for example `flat-ledger`, and upload all the files in this folder.
2. In the repository, go to **Settings → Pages**. Under "Branch", choose **main** and **/ (root)**, then **Save**.
3. After a minute your app is live at `https://<your-username>.github.io/flat-ledger/`.

### 4. Share it
- Send the link in your flat's WhatsApp group.
- On each phone, open the link and add it to the home screen:
  - **iPhone (Safari):** Share button → **Add to Home Screen**
  - **Android (Chrome):** ⋮ menu → **Add to Home screen** / **Install app**

## Protecting the ledger
- **Admin PIN:** set `ADMIN_PIN` near the top of `Code.gs` and keep it to yourself.
- **The admin PIN is never saved on a phone.** Typing it unlocks one admin action (one delete, one removal, one PIN reset, one confirm). Then the phone locks again. It also locks after a minute, or as soon as the phone is locked or the app is closed. So it's safe to type it on a flatmate's phone. If you think someone has seen it, change `ADMIN_PIN` in `Code.gs` and redeploy (Deploy → Manage deployments → Edit → New version).
- **15-minute rule:** only the person who added an entry can delete it, and only within 15 minutes of adding it, to fix typos. For everyone else, and after 15 minutes, the entry shows a lock and deleting it needs the admin PIN. Removing a flatmate always needs the admin PIN.
- **Nothing is really deleted:** deleted entries go to **Latest activity → See all → Recently deleted**, where anyone can **Restore** them. In the Sheet they stay in the Entries tab with `deletedAt` and `deletedBy` filled in.
- **Who did what:** each phone picks its owner's name once, and that person sets their own 4–8 digit **personal PIN** the first time. Switching the phone to someone else's name needs their PIN, so nobody can confirm a payment or delete an entry as someone else. Every change is listed under **Latest activity** and in the **Log** tab of the Sheet.
- **Forgot a personal PIN:** tap **Forgot PIN?** and enter the admin PIN, or clear that person's `pinHash` cell in the Members tab. They then pick a new one.
- **Settling up needs both sides:** when A taps **Mark paid** for "A pays B", the payment waits for B. B's phone shows "Did you get this money?" at the top. It only counts in the balances after B taps **Yes, got it**. If B taps **No**, it's cancelled and shows as rejected in the activity. Payments to or from the kitty don't need confirming. Right after unlocking with the admin PIN, you can confirm on someone's behalf.
- **Someone moving out:** settle up first, so their balance is ₹0 and no payment is waiting to be confirmed. Then tap **Remove** (needs the admin PIN). Their past entries stay in the copy with their name, and nobody's balance changes. In the Sheet they stay in the Members tab with a `left` date.
- **Removing someone who hasn't settled (admin only):** tap **Remove** twice and enter the admin PIN. Whatever they still owe (or are owed) is shared equally by everyone left: if they owed ₹300 and 5 remain, each of the 5 owes ₹60 more; if they were owed ₹300, each owes ₹60 less and the leaver doesn't get it back. This shows in the copy as "<name> moved out", and it can be deleted with the admin PIN to undo it.
- **Last resort:** in the Sheet, use **File → Version history** to go back to any earlier state.

## Good to know
- **Anyone with the link can add or delete entries.** Keep it inside the flat's group, or set a PIN.
- On a free GitHub account, the repository has to be public for Pages to work. People who find the repository can see the Sheet's web address, so set a PIN if that bothers you.
- Phones check for new entries every 15 seconds, and whenever someone opens the app. Tap the status pill at the top to refresh straight away.
- **The Sheet is your backup.** The `Members` and `Entries` tabs hold everything. You can read them, but edit them only if you know what you're changing: names are matched by the id in column A.
- **If you change `Code.gs` later:** go to **Deploy → Manage deployments → ✏️ Edit → Version: New version → Deploy**. The URL stays the same.
- Without a URL in `config.js`, the app runs in demo mode and saves to that device only.
