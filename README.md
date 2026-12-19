# Flat Ledger

A shared expense book for a flat of 4–6 people. Log purchases and advances, see who owes whom, and settle up in the fewest payments. Nobody needs to log in: the data lives in a Google Sheet owned by one person, and the website is free on GitHub Pages.

## One-time setup (about 15 minutes, done by one person)

### 1. Make the Google Sheet and its backend
1. Go to <https://sheets.new> and name the sheet **Flat Ledger**.
2. In the menu, open **Extensions → Apps Script**.
3. Delete the code that's already there, then paste in everything from [`apps-script/Code.gs`](apps-script/Code.gs).
4. Put a flat PIN on line 9, for example `const FLAT_PIN = "452190";`. Everyone types it once on their phone. Use 6 or more digits: the Sheet's web address is public (see "Good to know"). `""` means no PIN.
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
- **Nothing is really deleted:** deleted entries go to **Latest activity → See all → Recently deleted**, where anyone can **Restore** them (restoring a "moved out" balance share needs the admin PIN). In the Sheet they stay in the Entries tab with `deletedAt` and `deletedBy` filled in.
- **Who did what:** each phone picks its owner's name once, and that person sets their own 4–8 digit **personal PIN** the first time. Once anyone has a personal PIN, every change needs a name and that person's PIN. A phone that tapped **Not now** can look but not change anything, and it's asked for a name when it tries. Switching the phone to someone else's name needs their PIN, so nobody can confirm a payment or delete an entry as someone else. Every change is listed under **Latest activity** and in the **Log** tab of the Sheet.
- **Wrong PINs:** after 10 wrong tries of the admin PIN, or of one person's PIN, that PIN stops working for 15 minutes. After 50 wrong flat PINs, the ledger is locked for everyone for 10 minutes. This stops anyone from finding a PIN by trying every number.
- **Forgot a personal PIN:** tap **Forgot PIN?** and enter the admin PIN, or clear that person's `pinHash` cell in the Members tab. They then pick a new one.
- **Settling up needs both sides:** when A taps **Mark paid** for "A pays B", the payment waits for B. B's phone shows "Did you get this money?" at the top. It only counts in the balances after B taps **Yes, got it**. If B taps **No**, it's cancelled and shows as rejected in the activity. Payments to or from the kitty don't need confirming. If the person can't confirm, the admin can tap **Pending** and enter the admin PIN to confirm or reject it for them.
- **Someone moving out:** settle up first, so their balance is ₹0 and no payment is waiting to be confirmed. Then tap **Remove** (needs the admin PIN). Their past entries stay in the copy with their name, and nobody's balance changes. In the Sheet they stay in the Members tab with a `left` date.
- **Removing someone who hasn't settled (admin only):** tap **Remove** twice and enter the admin PIN. Whatever they still owe (or are owed) is shared equally by everyone left: if they owed ₹300 and 5 remain, each of the 5 owes ₹60 more; if they were owed ₹300, each owes ₹60 less and the leaver doesn't get it back. This shows in the copy as "<name> moved out", and it can be deleted with the admin PIN to undo it.
- **Last resort:** in the Sheet, use **File → Version history** to go back to any earlier state.

## Personal expenses (outings between some of you)
When two or three of you go out and one person pays, switch to **Personal** at the top and add it there. It works like this:
- **Pick who shared it.** The payer starts selected; tap the others. Untap the payer if they only paid for someone else, like a ticket for a friend. The same group stays selected for the next entry.
- **Not everyone had the same?** Tap **Exact amounts** and type each person's part, for example Rajnish ₹100, Akhil ₹400 and Nitish ₹300 when Rajnish paid ₹800. Leave the amount blank and it uses their total. If you type an amount too, the parts must add up to it, and the app shows what's still left to share out.
- **Each pair settles directly.** If Rajnish paid ₹900 for himself, Akhil and Hemant, the app shows "Akhil pays Rajnish ₹300" and "Hemant pays Rajnish ₹300". Nobody is told to pay someone they didn't go out with. If two people owe each other, it nets out to one payment.
- **Settling up works the same as the flat's.** Tap **Mark paid**, and the other person confirms.
- **It never touches the flat's balances or the kitty.** There are no advances in Personal, and the kitty can't pay.
- **The app always opens on Flat.** Coming back after more than 5 minutes away also returns to Flat. A quick switch to another app (to pay on UPI, say) keeps you on Personal.
- **Personal opens on "Only me"**, showing just what you were part of. Anyone in the flat can switch to **Everyone**, so it's separate, not secret.
- **Personal has its own Latest activity and Recently deleted.** Deleting follows the same rules as the flat: delete your own entry within 15 minutes, otherwise use the admin PIN. Flatmate and PIN changes show under Flat.
- **Someone moving out:** removing a flatmate still works if they have personal debts. Those debts stay under Personal until they're paid.
- **Needs the updated `Code.gs`.** Until it's deployed, the Personal switch stays hidden, and **Exact amounts** only shows once the newest version is deployed. In the Sheet, personal rows have `p` in the `book` column of Entries; exact amounts are in the `shares` column, in the same order as the names in `split`.

## Good to know
- **Anyone with the link and the flat PIN can see the ledger.** Keep both inside the flat's group.
- **Typing amounts:** `1,200` and `1,25,000` are read as thousands; `12.50` (or `12,5`) as decimals. Amounts over ₹1 crore are refused as typos.
- **No internet?** The entry isn't saved, and the app says so. What you typed stays in the form, so tap **Add** again once you're back online.
- **Flatmate names must be different**, so balances can't be mixed up.
- **Someone moving in:** add them under **Flatmates**. Older entries don't list them as "excluded", since they weren't living there yet.
- On a free GitHub account, the repository has to be public for Pages to work. People who find the repository can see the Sheet's web address, so set a PIN if that bothers you.
- Phones check for new entries every 15 seconds, and whenever someone opens the app. Tap the status pill at the top to refresh straight away.
- **The Sheet is your backup.** The `Members` and `Entries` tabs hold everything. You can read them, but edit them only if you know what you're changing: names are matched by the id in column A.
- **If you change `Code.gs` later:** go to **Deploy → Manage deployments → ✏️ Edit → Version: New version → Deploy**. The URL stays the same. New versions add any new Sheet columns by themselves (for example `joined` in Members), and older phones keep working.
- Without a URL in `config.js`, the app runs in demo mode and saves to that device only.
