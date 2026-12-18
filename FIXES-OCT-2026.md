# BunkSoft — October 2026 review: what was wrong and what changed

Subsel Tech Solutions Pvt Ltd · version 1.1.0

An end-to-end review of the trading logic found eighteen defects. Four of them
were producing wrong money silently — no error, no warning, just a figure that
did not match the forecourt. This file is the record of each one: what it did,
what it does now, and where the proof lives.

**Before you deploy this release, run [`supabase/fixes.sql`](supabase/fixes.sql)
in the Supabase SQL editor.** The web app expects the columns and functions it
adds; without them, saving a shift fails. It is safe to run on an existing
database and safe to run twice.

---

## The four that lost money

### 1. A totalizer that wrapped past all nines erased the sale

Sold litres were `closing − opening − test`, floored at zero. When an
eight-digit meter head rolls over — opening 99,999,000, closing 500 — that
arithmetic gives a negative number, the floor turns it into zero, and a real
1,500-litre sale disappeared from the books with the cash still in the drawer.
Tank stock did not move either, so the next dip showed a 1,500-litre "gain"
that nobody could explain.

Readings now carry `rollover_add`: the litres the wrap swallowed. When a
closing is below its opening, the entry form offers to record the rollover and
shows the litres it would produce; the operator confirms or corrects the
reading. `reading_sold()`, the stock trigger, the shift report, the day PDF and
the day-book CSV all read the same formula, so stock and sales cannot disagree.

### 2. Retiring a nozzle or product erased every day it had worked

`loadConfig()` filtered archived rows out, and historic readings were then
joined against the current nozzle list. Retire a dispenser and its sales
vanished from every day it had ever run — including closed months and the P&L
for last financial year.

Archived rows are now loaded and carry an `archived` flag. The entry forms,
Settings and the rate card show only live rows; anything that reads the past
resolves against every nozzle that has a reading, labelled "retired".

### 3. The opening meter fell back to zero outside the loaded window

A nozzle's opening was worked out from whatever days happened to be in the
browser's memory. Open a date outside that window and it fell back to 0 — and a
shift saved that way booked the meter's entire lifetime total as one day's sale.
On a meter reading 1.2 crore litres that is a day's sale of about ₹120 crore.

A new `last_closings()` function answers the question from the records. The app
asks the server for the previous closings every time the date changes, and uses
the in-memory answer only when it has one.

### 4. A dip was compared against a stale book figure

The app sent `book_qty` from the tank figure held in that browser. If another
device had sold fuel since the page loaded, the gain or loss logged was wrong —
and because a dip *sets* stock, that error was then baked into the tank.

`record_dip()` reads the book figure on the server, under a row lock, inside the
same statement that writes the dip. The browser no longer sends it at all.

---

## Readings and rates

### 5. A closing below its opening was silently zeroed
Nothing warned, on screen or in the database. The entry form now flags it as
you type, the save offers the rollover or refuses, and `trg_reading_sane()`
refuses it in the database as well.

### 6. Test litres could exceed what passed the meter
10 litres through the nozzle with 50 claimed as test was accepted, and 40 litres
left the tank unaccounted. Refused now in the form and in the database.

### 7. A shift could be closed against an unset selling rate
500 litres were booked as a ₹0 sale, and the cash collected showed as excess.
Closing now refuses, naming the product whose rate is missing.

### 8. A missing purchase rate was reported as 100% profit
The margin treated unset cost as zero cost. The dashboard and the P&L now say
the margin is unavailable and name the cause, rather than printing a profit.

### 9. Revising a rate restated shifts already closed and signed
Shift value was recomputed from the day's rates on every render. The rate card
is now frozen onto the shift as it closes (`shifts.rates_at_close`); the app
values a closed shift at its frozen rates and an open one at the live rates,
and says which on the report.

---

## Cash, credit and expenses

### 10. A credit limit was recorded but never enforced
A slip that takes a customer past their limit now shows what the outstanding
would become and by how much it breaches, and is issued only on a confirmation.

### 11. Negative amounts were accepted
A negative expense quietly raised the day's profit; a negative deposit, payment
or credit slip did the equivalent elsewhere. All four now require an amount
above zero.

### 12. A deposit could exceed the cash in hand
Banking more than the drawer holds now states the shortfall and asks first.

### 13. A payment could exceed the outstanding without comment
Legitimate as an advance, but usually a mistyped figure. It now says what the
advance would be and asks.

### 14. A decantation larger than the tank was accepted
80,000 litres into an 8,000-litre tank. It now says how much will fit and asks.

### 15. A credit slip orphaned by a cleared shift was adopted by shift one
`credit_txns.shift_id` is `on delete set null`, so clearing a shift leaves its
slips behind. They were being handed to whichever shift happened to be first,
inflating that shift's credit and throwing its short/excess out. They now sit in
the day's own list, counted in the day's credit, named on the shift screen and
on the day PDF as belonging to no shift.

### 16. Expense heads were case-sensitive
"Diesel", "diesel" and "Diesel " were three separate heads in every report.
They are one head now, displayed with the spelling first used.

---

## Reports and concurrency

### 17. A report could be computed from part of the period
PostgREST caps a response at 1,000 rows. A year of a four-nozzle, two-shift bunk
is past that on the readings alone, so the P&L was computed from however much
fitted — and days never read look exactly like days with no trade. Every table
is now walked in pages until exhausted, the app tracks which dates it has
actually read, and a report over a period with gaps says so, offers to load the
rest, and puts the warning in the exported CSV too.

### 18. Two people saving the same shift: last write won, silently
The shift was written with a blind upsert. Two operators on two phones, and
whoever pressed Save second erased the other's entries with no indication that
anything had been lost. The save is now conditional on the `updated_at` the
browser last read; if somebody else has saved in the meantime it is refused, the
other person's entries are loaded onto the screen, and the message says so.

**Also found while fixing this:** every message raised inside a save — including
every error — was being destroyed by the re-render that followed it, because
toasts lived in the container `render()` rewrites. They now have their own
container, and an error stays on screen longer than a confirmation.

---

## Proving it

| Suite | Checks | Covers |
|---|---|---|
| `psql -f supabase/test_fixes.sql` | 20 | rollover arithmetic, reading validation, `record_dip()`, `last_closings()`, the shift delete policy, the anon role |
| `npm run test:domain` | 32 | one case per finding, against the real application |
| `npm test` | 20 | a full day at a bunk, unchanged |
| `npm run test:admin` | 73 | the administration console, unchanged |
| `npm run test:headers` | 42 | the security headers and the CSP, unchanged |
| `psql -f supabase/test_admin.sql` | 83 | the administration rules, unchanged |
| `psql -f supabase/test_rls.sql` | — | tenant isolation and triggers, unchanged |

`npm run test:all` runs the four browser suites in order.

---

## Files changed

```
supabase/fixes.sql          NEW — run this in Supabase before deploying
supabase/test_fixes.sql     NEW — 20 checks on the above
test/domain-e2e.mjs         NEW — 32 checks, one per finding
web/js/db.js                archived reference data, lastClosings, paged
                            loadRange, stale-write guard, record_dip,
                            backwards-walking ledger, unassignedCredit
web/js/app.js               rollover entry and confirm flow, meter validation,
                            frozen rates, archived-aware helpers, amount and
                            limit guards, head normalisation, period-gap
                            warning, toast container
web/index.html              a toast container outside the re-rendered layer
web/css/app.css             styling for it
test/fake-supabase.js       rollover, the sanity trigger, record_dip,
                            last_closings, range() paging, shift updated_at
test/e2e.mjs                sets a rate for every product, since a shift can no
                            longer be closed without one
README.md                   fixes.sql in the install order, the new suites
package.json                version 1.1.0, test:domain
```

---

# 13 October — the deployment failure, and what changed because of it

Version 1.1.1.

The 1.1.0 web app went live before `supabase/fixes.sql` had been run on the
database. Every shift save then failed with:

> Could not find the 'rates_at_close' column of 'shifts' in the schema cache

Three things were wrong with that, and all three are fixed.

### 19. A missing migration stopped the forecourt

The app assumed its columns existed. If they did not, saving a shift failed
outright — an operator with a drawer full of cash and a sheet of meter
readings could not record them, and the message told them nothing they could
act on.

The app now asks the database once at startup whether the migration is there,
and works either way. Without it, the shift, the readings, the stock movement,
the credit and the cash all save exactly as before; only the four things that
genuinely need the new schema are switched off — meter rollover, the frozen
closing rates, the server-side dip and the server-side opening reading. Every
write is also attempted a second time without the new fields if the database
rejects them mid-flight, so a stale PostgREST cache cannot lose a shift
either.

The owner sees a plain banner naming the file to run. The operator sees
nothing broken.

### 20. The API did not know about the new columns

PostgREST serves Supabase's REST API from a cached copy of the schema, so a
column added a moment ago is still missing as far as the app is concerned.
`fixes.sql` now ends with `notify pgrst, 'reload schema'`, so the app works
the moment the file finishes rather than several minutes later.

### 21. Every field on the sign-in screen was unstyled

The stylesheet listed `input[type=text]`, `number`, `date` and `tel` — and
nothing else. `email`, `password`, `url` and a bare `<input>` all fell through
to the browser's default narrow box, which is why the Email and Password
boxes sat visibly short of the Sign in button beneath them. The rule now works
by exclusion, naming only the few controls that must *not* be full width, so a
type nobody thought of can never be missed again. Focus rings were added to
match the admin console.

The sign-in card is also centred in the window now rather than sitting at the
top with a large empty area beneath it — using `margin:auto` on a flex child,
which, unlike `align-items:center`, still scrolls properly when the card is
taller than the window.

### Proving it

`npm run test:nomigration` — 16 checks against a database where `fixes.sql`
was never run: the app opens, the banner names the file, the shift saves, the
litres and the value are right, stock moves, the dip records against a freshly
read book figure, and once the migration is applied the banner disappears and
the full feature set returns.

---

# 14 October — three reported issues

Version 1.2.0. No database change; web files only.

### 22. A credit slip was counted as money received

The shift meter had one figure labelled **Received**, and it was
`cash + card + UPI + bank + credit`. Issue a ₹3,715 credit slip against an
empty drawer and the screen reported ₹3,715 received, when nothing had come
in. The number was right for the short/excess calculation — fuel sold on
credit is part of the amount due, so it has to be matched by the slips or
every credit sale would look like a shortage — but it was being shown under a
label that said something else entirely.

They are now two figures:

- **Collected** — cash, card, UPI, bank transfer. Money.
- **Credit** — the slips.
- **Accounted** — the two added together, which is what the amount due is
  compared against.

The shift report, the WhatsApp summary and the shift PDF all read the same
way: *Collected in money*, then the slips, then *Total accounted*. The PDF's
"Collected" card also used to leave bank transfer out of its total; it does
not now.

### 23. Settings → Team is hidden

Hidden at the customer's request until the invite flow is settled. One
constant controls it — `SHOW_TEAM` at the top of `web/js/app.js`. Setting it
to `true` brings the panel and its two actions straight back; nothing else
needs changing, and the membership API underneath is untouched. Staff are put
on a bunk from the administration console in the meantime.

The API is still exercised by the test suites while the panel is hidden, so
turning it back on cannot find it quietly broken.

### 24. The two rate screens disagreed

**Revise rates** writes the rate for one date, into `business_days.rates`.
**Settings → Products** holds the standing rate on the product row — what a
new day starts from, and what values the stock. Revising a rate never touched
the standing one, so the two drifted apart: Settings kept showing a figure
nobody had used for weeks, the stock valuation used that stale figure while
the P&L used the day's, and every new day opened on the old rate.

Revising rates for today or any later date now moves the standing rate with
it, because that is the owner saying what the rate *is*. Back-dating a
correction to an earlier day still changes that day alone. Editing the
standing rate in Settings while standing on today does the reverse — today
moves too.

Settings also gained a **Today** column showing what the open date is actually
set to, with a warning mark when it differs from the standing rate, so the two
can never silently disagree again.

### Proving it

Three new cases in `npm run test:domain` (45 checks now): a credit slip is not
collected money, Settings does not offer the Team panel, and the two rate
screens agree in both directions.

---

# 14 October, later — the blank page

Version 1.2.1. Web and hosting config only; no database change.

A refresh of the live site showed nothing but the blue background. Two
fallbacks had lined up, and each one is a defect on its own.

### 25. The host answered a missing asset with the HTML shell

`vercel.json`, `netlify.toml` and `deploy/nginx.conf` all ended with a
catch-all that sends any unmatched path to `index.html` — the normal
arrangement for a single-page app. But it applied to `/js/app.js` too. When
that file was missing from a deployment, the browser asked for a JavaScript
module and was handed a page of HTML with a perfectly valid `200 OK`. It threw
`Unexpected token '<'`, nothing rendered, and the page gave no clue at all —
no error on screen, and a 200 in the network tab.

All three configs now exclude `/js/`, `/css/`, `/icons/`, `sw.js` and the
manifest from the catch-all. A missing asset 404s honestly and the console
names the file.

### 26. The service worker did the same thing, and cached the result

On a network failure the worker returned `index.html` for *any* request it
could not satisfy, scripts included — the same blank page, but reached from
the other direction. Worse, because the host's rewrite returned a valid 200,
the worker happily cached that HTML against the `/js/app.js` key. From then on
the app stayed blank even after the real file was deployed, until the cache
name changed.

Now: the shell stands in only for a navigation; anything else gets an honest
`504`. And HTML is never cached against a `.js`, `.mjs`, `.css`, `.json` or
`.webmanifest` url, whatever status it arrives with. The cache name is bumped
to `bunksoft-v6` to clear any entry an earlier build poisoned.

### Proving it

`npm run test:sw` — 8 checks driving the real `web/sw.js` in a stubbed worker
scope: a host that rewrites a missing asset to the shell is passed through but
not cached; a genuine module still is; an offline script request gets a 504
rather than HTML; an offline page still gets the shell; a cached module is
still served; and the admin console is never intercepted.

### 27. A comment in vercel.json failed the deployment

The exclusion added for #25 carried a `"//"` key holding the explanation.
Vercel validates every rewrite entry against a strict schema and rejects any
property it does not know, so the build failed and production went red. JSON
has no comments; the reasoning lives in this file instead.

The pattern was also simplified to directories alone —
`/((?!admin|js/|css/|icons/).*)` — so there are no backslash escapes for
path-to-regexp to trip on.

`npm run test:sw` now also validates `vercel.json`: that it parses, that no
entry carries a key Vercel would reject, that there is no unknown top-level
key, and that the catch-all does not match `/js/`, `/css/` or `/icons/` paths
while still matching an ordinary route. That check fails on exactly the
mistake that broke this deployment.

---

# 14 October, evening — three more from testing

Version 1.3.0. **`supabase/fixes.sql` must be run again** — it has gained a
trigger. It is safe to run on a database that already has it.

### 28. The opening meter reading could be typed over

It is carried from the previous shift's closing, and it decides how many
litres the shift is credited with. Any operator could edit it: lower the
opening and the shift shows more litres sold than passed the meter; raise it
and fuel disappears. Nothing on screen discouraged it.

The field is read-only now. An owner or manager can unlock it deliberately —
a button, a confirmation naming what unlocking changes — for the one case
that needs it, a meter reset or swapped. The unlock lasts until the shift is
saved or the date or shift changes, then it locks again on its own.

### 29. A tank accepted more than it could hold

A decantation larger than the room left was a confirmation, so a mis-keyed
80,000 for 8,000 went through on a reflex OK and left the tank holding more
than its capacity. This is not a judgement call — the fuel will not go in —
so it is refused outright, and the message says how much will fit. The one
legitimate escape is named: if the book figure itself is wrong, record a dip
first and it corrects with a trail. A load that fits is unaffected.

A dip larger than the tank's capacity is refused the same way.

### 30. Deleting a dip left the stock where the dip put it

`dips_stock` fired on INSERT only. A dip SETS stock, so recording 7,180 L
against a book figure of 8,000 moved the tank to 7,180 — and deleting that
dip, a mis-keyed figure say, left the tank standing at 7,180 with nothing on
record to explain it. The 820 L never came back.

`trg_dip_undo()` now fires on DELETE and gives it back as an adjustment, not
a reset, so sales and decantation since the dip survive. If a *later* dip has
been taken on the same tank, that one already decides the figure and deleting
the older one correctly changes nothing.

### Proving it

Twelve new checks in `npm run test:domain` (57 now): the opening is read-only
and a scripted edit does not survive, the unlock round-trips, an over-capacity
load and an over-capacity dip are both refused while a load that fits is
accepted, and deleting a dip restores the tank. The trigger's three cases —
undo, a sale surviving the undo, and an older dip under a newer one — are
proved directly against Postgres.

`test/headers.mjs` now reads `vercel.json` as JSON rather than by regex; a
reflow of that file's whitespace had made the policy comparison silently find
nothing.

---

# 14 October, late — the SQL files were not re-runnable

Version 1.3.2.

Every one of these files says "safe to run again" at the top. Three of them
were not, and it only showed when a customer actually re-ran them.

### 31. Re-running a file failed partway through

- `fixes.sql` dropped the old `shifts_write` policy but created
  `shifts_insert`, `shifts_update` and `shifts_delete` without dropping them
  first, so a second run died on *policy "shifts_insert" already exists*.
- `admin.sql` did the same with five policies on `profiles` and `memberships`.
- `admin.sql` defines `admin_businesses()` twice — an early version, then a
  later one that adds the `disabled` flag. Only the later one dropped the
  function first, so a second run could not narrow the return type back.
- `schema.sql` had the same problem with `my_bunks()`, which `admin.sql`
  widens.

A failure partway is worse than a failure at the start: some statements have
already committed, and which ones depends on where it stopped.

Every `create policy` in all three files is now preceded by
`drop policy if exists`, and both re-defined functions are dropped before the
first definition. Four consecutive passes of
`schema → admin → fixes → lock_signups` now run clean, and
`supabase/test_fixes.sql` still reports all 20 checks passing afterwards.

### 32. Re-running schema.sql silently re-opened self sign-up

`schema.sql` ends with `grant execute on all functions in schema public to
authenticated`, which hands back `create_bunk()` — the function `admin.sql`
deliberately revokes so that nobody can create their own bunk outside the
administration console. Anyone re-running `schema.sql` on a live database
quietly undid that, with no error and nothing on screen.

The files must therefore be run **in order, and the later ones re-run after an
earlier one**: `schema.sql` → `admin.sql` → `fixes.sql`. That was always true
and is now stated at the top of `schema.sql` itself, where someone about to
paste it will see it.

Verify a live database with:

```sql
select
  has_function_privilege('authenticated','public.create_bunk(text,text,text,boolean)','EXECUTE') as self_create_bunk,
  has_table_privilege('authenticated','public.platform_admins','SELECT')                        as read_admins,
  exists(select 1 from pg_trigger where tgname = 'dips_undo')                                   as dip_undo_installed;
```

`false`, `false`, `true`.

---

# 15 October — a receipt for a credit payment

Version 1.4.0. Web files only; no database change.

### 33. A customer who paid part of what they owed walked away with nothing

A regular rarely clears the whole outstanding — they pay what they have and
the rest carries. Recording that produced a toast and a row in a list, and the
customer had nothing in hand saying what they had paid or what was left. The
next conversation about it is then one person's memory against another's.

Recording a payment now opens a receipt in the same house style as the shift
closing report, carrying everything such a slip has to:

- the bunk's name, brand and place
- a receipt number that is stable for that payment and carries its date
  (`RC-261015-DA110`), so a reprint is the same slip rather than a new one
- who it was received from — name, and vehicle and phone where they are on
  record
- the payment mode and reference
- **outstanding before**, **amount received**, **balance still due** — the
  three figures the argument is usually about
- the amount in words, in Indian numbering ("Rupees One Thousand Seven Hundred
  Sixty Five only")
- signature lines for the customer and whoever took the money, with the
  signed-in email beside it

A payment that clears the account reads "Balance — account settled" in green
rather than a red zero; one that overpays shows the advance held.

It can be sent as a PDF or copied for WhatsApp, and reprinted later from the
day's receipt list or from any payment row in the customer's ledger. Every
figure is derived from the ledger itself, so an old receipt reprints exactly
as it was issued rather than against today's balance.

### Proving it

Ten new checks in `npm run test:domain` (67 now): the receipt opens by itself,
names the customer, shows all three figures, spells the amount in words,
carries a receipt number, reprints identically from the list, and reads as
settled when the balance reaches zero. `test/e2e.mjs` also now confirms a
receipt is issued in the ordinary day's run.

---

## Round 7 — 15 October 2026 (afternoon)

Three things, reported from the live site.

### 34. The dashboard panels and tiles did not line up

Each panel sized itself to its own contents, so two panels side by side ended
at different heights and left a ragged step between them; the summary tiles
did the same, with the big figure sitting at a different height in each tile
depending on how long its label wrapped. On a wide screen it read as a page
that had not been finished.

The row now stretches its panels to a common height, each panel lays its
body out as a column and lets the last block take up the slack, and every
tile pushes its figure to the bottom of the tile so the numbers sit on one
line across the row. Buttons no longer wrap their label onto a second line
and grow taller than their neighbours.

Same fix applies to the P&L Reports page, which uses the same row.

### 35. The create-business fields in the admin console sat on different lines

The password field, its button and the hint below it each claimed a line of
their own, so the section ran down the page instead of across it. The four
password rows in the console now put the field and its button on one line,
with the field taking the free width and the button keeping its full size,
and the hint moved underneath where it belongs. The row wraps rather than
overflowing on a narrow window.

### 36. Forgot password did nothing

The sign-in screen offered no way back in. Anyone who forgot their password
had to be reset by hand from the admin console, which is a phone call to
somebody at Subsel in the middle of a shift.

The sign-in screen now has **Forgot password**. It asks for the registered
email, sends the reset link through Supabase and says so plainly — the same
message whether or not the address is on record, because telling a stranger
which emails are registered is handing them half the login.

Following that link opens the app on a **Choose a new password** screen and
nothing else: the bunk does not open underneath it, so nobody can walk past
the reset and straight into the forecourt. The new password is checked for
length and for not being letters alone, and has to be typed twice. Once it is
set the recovery token is wiped from the address bar and the app opens
normally.

A link followed in a tab that already had the app open is handled too — the
browser does not reload a page when only the `#` part of the address changes,
so the app watches for that and stops at the reset screen anyway.

**One setting is needed on Supabase for this to work.** In the Supabase
dashboard → Authentication → URL Configuration, the app's address must be in
**Redirect URLs**:

```
https://bunk-soft.vercel.app
https://bunk-soft.vercel.app/
```

and **Site URL** set to `https://bunk-soft.vercel.app`. Without this Supabase
refuses to send the user back and the link lands on an error page. For local
testing add `http://localhost:4173` as well.

### Proving it

Nine new checks in `npm run test:domain` (**76** now): the reset screen
appears in a fresh tab and in an already-open tab, the bunk stays shut behind
it, a short password and a letters-only password and a mismatch are each
refused, a good one is accepted, the token is wiped from the address bar, and
the new password signs in. The other five suites were re-run against the
changed CSS and router and are unchanged: 19 / 19 / 73 / 42 / 17.

Version 1.4.1. Service-worker cache bumped to `bunksoft-v8` so returning
phones pick up the new stylesheet. Web files only; no database change.

### 37. "A reset link is on its way" was printed in alarm red

The sign-in screen had one message box and it was red, because until now every
message it carried was a correction. The reset confirmation went into the same
box, so a successful reset request looked like a failure and the operator
stopped there instead of going to look in their inbox.

A second box in green now carries good news; corrections stay red. The
confirmation also names the address the link went to, mentions the spam
folder, says the link lasts an hour, and keeps the address in the field so
nobody types it twice.

The footer still read "Need an account, or a password reset? Contact your
BunkSoft administrator" — advice the screen had just made unnecessary, and the
line sitting directly under the confirmation was what the operator read. It
now reads "Need an account? Contact your BunkSoft administrator."

Ten new checks in `npm run test:domain` (**86** now).

Version 1.4.2, service-worker cache `bunksoft-v9`.

---

## Round 8 — 16 October 2026

### 38. Decantation went in with half the figures missing

Quantity and rate were both optional. A rate left blank was taken as nothing,
which valued the whole delivery at zero and quietly made every margin after it
wrong — easy to let through, hard to find weeks later in the P&L.

Both are now marked with a red asterisk and refused if empty, and a rate of
zero is refused too. A refusal names the box it is about and outlines it in
red, instead of a toast that leaves the operator hunting across the row; the
mark clears on the next keystroke. The dip quantity is marked the same way.

### 39. A tank showed −5,056 L, and still took sales

A book figure below zero is arithmetic, not fuel. It means the meters have
recorded more litres out than the book ever had in, and printing "−5,056 L"
states a quantity that cannot exist.

Three changes:

- **The card never reads below empty.** The figure is floored at zero and the
  tank is flagged `empty`. The shortfall is named underneath for what it
  actually is — "Meters have recorded 5,056 L more than this tank held" — with
  the two ways to settle it: a dip if the book is wrong, a decantation if a
  delivery was missed. The stored figure is untouched; only the display is
  floored, so nothing is quietly rewritten.
- **Sales Entry says so before anything is typed.** A red bar above the meter
  table names the empty tanks and says readings on their nozzles cannot be
  saved yet.
- **Saving is refused.** A reading that moves litres on a nozzle fed by an
  empty tank is stopped, naming the tank and the nozzle. An owner or manager
  can still override, because a bunk that began using BunkSoft mid-month has
  fuel in the ground the book has never been told about and refusing every
  shift would shut the forecourt — but the dialog says plainly what the
  override costs. An operator cannot override.

Only today's entry is checked. Book stock is one live figure rather than one
per day, so a shift being entered for a past date is still judged by its
readings alone.

### 40. Chart labels were nearly twice the size they were written at

The chart is drawn in its own coordinate system and then stretched to fill the
panel, so a label written as 10px came out at 19 on a wide screen. The size is
now worked out from how far the chart was stretched, so the dates and the
rupee scale land at exactly 8px on the glass whatever the window width — and
again when it changes. `LABEL_PX` in `app.js` is the one number to move if 8
turns out too small.

### Proving it

Twenty-eight new checks across `npm run test:domain` (**111** now), covering
every refusal above, the floored card, the warning bar, both sides of the
override, and the measured on-screen label size.

`test/e2e.mjs` and `test/nomigration-e2e.mjs` now decant into the tanks before
entering a shift. A new bunk's tanks start empty in the book, so selling out
of them was never a real sequence — the new rule simply made the fixtures say
so out loud.

Version 1.4.3, service-worker cache `bunksoft-v10`. Web files only; no
database change.

---

## Round 9 — 20 October 2026

### 41. 8px was too small to read

Round 8 took the chart labels from an accidental 19px down to the 8 that was
asked for, and on the real fifteen-day chart that turned out to be too small
to read across the room. `LABEL_PX` is now **11** — the ordinary size for an
axis label, and the thing both earlier numbers were overshooting.

The check in the domain suite now reads the target off the app instead of
restating it, so moving this number again cannot leave the test quietly
measuring the old one.

Version 1.4.4, service-worker cache `bunksoft-v11`.

---

## Round 10 — 26 November 2026 (v1.5.0)

The senior QA review of 14 Nov (14 issues) and the developer review of 26 Nov
(4 more) — all 18 fixed — and two features the client asked for.

**Run `supabase/fixes_nov.sql` in the Supabase SQL editor, after deploying
this build.** The app falls back to its older save until it is run; the older
app cannot save an operator's shift once it has been.

### New features

- **F1. Add product works.** It inserted a placeholder with the fixed code
  `new`, and the database allows a code once per bunk, archived products
  included — so the first press worked and every later one failed. It now
  opens a form (name, short name, selling and purchase rate, all required),
  gives the product a code no other product has, and puts it on today's rate
  board.
- **F2. Ledger PDF.** The customer ledger has a Download PDF button beside
  Close: an account statement with every entry, newest first like the screen,
  and a total row. The ledger now also shows the opening balance, which lived
  on the account and was never listed — the rows did not add up to the
  outstanding figure.

### Fixes

| ID | What was wrong | Now |
|---|---|---|
| C-1 | An operator could reopen a closed shift and change its cash | Closed shifts are read-only to operators, on screen and in the database |
| C-2 | An operator could edit or delete any money record | Operators add today's and yesterday's records and change only an open shift; edits and deletes are owner/manager |
| C-3 | No record of who changed what | `bunk_audit`, filled by triggers, unchangeable; Settings → Activity log |
| H-1 | Database took negative amounts, overfills, duplicate invoices | Refused by a trigger with a plain message |
| H-2 | Opening cash carried the book figure, repeating a shortage | Carries the counted cash, from the calendar day before |
| H-3 | Negative cash accepted | Refused |
| H-4 | CSV cells could carry live Excel formulas | Such text is written behind an apostrophe |
| D-1 | A dropped connection mid-save left a closed shift with no readings and wiped the typed ones | `save_shift()` writes both in one transaction; a failed save keeps what was typed |
| M-1 | Entries on future dates | Refused |
| M-2 | Any role could push credit past a limit | Owner/manager only |
| M-3 | Slip amount not checked against litres × rate | Asked when they differ by more than a rupee |
| M-4 | Reopening a shift lost its frozen rates | Kept through a reopen and re-close |
| M-5 | Meter boxes too narrow on a phone; toasts off-screen | Boxes keep an eight-digit width; toasts stay on screen |
| M-6 | No way to enter a new bunk's stock | Settings → Opening stock (`set_opening_stock()`), refused once a tank has history; sample data starts half full |
| D-2 | A blank closing read as 0 and offered as a rollover | Blank is "not read"; closing a shift with blanks asks first |
| D-3 | Every save reloaded up to 4,000 ledger rows | Balances only; a ledger loads when opened |
| D-4 | Admin "signed up today" used the UTC date | The India date |
| L-1 | Console handle on the live site | Only on a local machine, or with `debug: true` in config.js |

### Proving it

- `supabase/test_fixes_nov.sql` — **59 checks** on real PostgreSQL, including
  every operator attack and invalid record from the 14 Nov report, now
  refused, and everything an operator does every day, still allowed.
- `test/nov-e2e.mjs` — **75 checks** in the browser, one section per item.
- The six earlier suites, unchanged at 286; the two main ones also pass
  against a database without `fixes_nov.sql` (the fallback path).
- The in-memory test backend now enforces products' unique code, the role
  rules and the sanity checks, so it can no longer pass a bug the real
  database would refuse.

Version 1.5.0, service-worker cache `bunksoft-v12`.

---

## Round 11 — 7 December 2026 (v1.6.0)

**Run `supabase/fixes_dec.sql` in the Supabase SQL editor, after deploying
this build.** Until then Oil Sales and Add stock say which file to run, and
everything else works as before.

### Changes

- **Product rates optional.** Settings → Add product asks only for the name
  and short name. Blank rates are 0, set later on the rate board.
- **Add stock** (Stock page, beside Dip reading). Litres put into a tank:
  2,400 L + 1,000 L = 3,400 L. No invoice, rate or purchase is recorded, so
  sales, margin, P&L and the purchase rate do not change. It starts from the
  stock shown, which is never below zero, refuses an overfill, shows the sum
  before saving, and can be removed by an owner or manager, which takes the
  litres back out. Done by `add_tank_stock()` under a row lock.
- **Lubricant oils.**
  - Settings → Lubricant oils: add an oil (name, SKU, price incl. GST,
    GST %, opening stock, reorder level), edit prices in the table, **+ Stock**,
    remove. One click adds the client's 31-item oil sheet, prices blank.
  - **Oil Sales** page: search, stock per oil (Out of stock when none),
    quantity and Add to cart, a cart with + / −, checkout with customer name,
    phone, discount and payment mode (Cash, UPI, Card, Credit), a bill with a
    PDF download, and the day's bills with totals by mode.
  - `record_oil_sale()` takes prices from the database, checks and takes the
    stock in one transaction, numbers bills with no gaps, and puts a credit bill
    on the customer's ledger as slip `OIL-<bill>`. Operators bill today and
    yesterday and cannot exceed a credit limit; owners and managers cancel a
    bill, which returns the stock and takes the credit off the ledger.
  - Kept apart from fuel: oil bills do not touch tanks, shifts, the cash book or
    the P&L, and an oil credit bill is not counted as a fuel credit slip.
- **Layout.** Same colours and theme. Form rows put their button on the line
  with the fields instead of a row of its own; boxes and buttons share one
  height; panel headings share one height; numbers in tables line up on the
  right; content is centred on wide screens; the dashboard chart no longer
  leaves an empty block under it.

### Proving it

- `supabase/test_fixes_dec.sql` — **54 checks** on PostgreSQL 16.
- `test/dec-e2e.mjs` — **73 checks** in the browser, including the operator
  and a database without the update.
- The earlier suites all pass; the November suite now expects the rates to be
  optional.

Version 1.6.0, service-worker cache `bunksoft-v13`.

### 7 December, later (v1.6.1) — oil purchase invoices

**Run `supabase/fixes_dec.sql` again** after deploying; it is safe to re-run
and adds what this needs.

- Settings → Lubricant oils has **Oils** and **Invoices** tabs. Everything
  bought on a date is one purchase invoice, numbered by the date
  (`PUR-20261207`); the next day starts a new one. Lines are added on the
  Invoices tab (oil, pieces, rate, supplier bill no.) or with **+ Stock**, which
  now asks for the purchase rate. Each invoice downloads as a PDF; earlier
  invoices from the last 60 days are listed with View and PDF.
- An oil's opening stock (from Add oil) is not a purchase and stays off the
  invoices. A mistaken line can be taken off by an owner or manager, which also
  takes the pieces out of stock — refused once they have been sold.
- `add_oil_stock()` now takes the rate and supplier bill; `remove_oil_stock()`
  is new. 63 SQL checks, 88 browser checks.

---

## Round 12 — 9 December 2026 (v1.7.0) — admin console redesign

The client asked for an admin console that someone with little computer
experience can use. Only the interface changed: every database call, check and
permission is exactly as before. No SQL to run.

- **Home** asks "What do you want to do?" with four big buttons: Add a new
  bunk, Add a worker, Forgot password, Switch a bunk off or on. Under them,
  three numbers (bunks, used this week, need a look) and the newest bunks.
- **Add a new bunk** is its own screen in three numbered parts (the bunk, the
  owner, their password), with one-tap oil company buttons. What was typed is
  kept if the create is refused.
- **Ready screen** after creating: the login details large, with **Send on
  WhatsApp**, **Copy** and **Print**, and a reminder that the password is shown
  only once. The same buttons appear on every login card (worker, new password).
- **Bunks** and **Users** are cards, not wide tables, with a large search box
  and plain status words: Working, Not started yet, Not used for N days,
  Switched off, Blocked. Plain words throughout: Switch off/on (was
  Disable/Enable), Block/Unblock (was Suspend/Reactivate), Admins, History.
- **Add a worker** and **Forgot password** from Home first ask which bunk or
  which person, then open the usual form.
- Larger type (16–18 px), 48–58 px buttons and fields, simpler dialogs; on a
  phone the four jobs stack and the cards drop the wide columns.
- `test/admin-e2e.mjs` follows the new screens and words: 76 checks pass.

### 9 December, later (v1.7.1) — full-width admin layout

- A left sidebar (Home, Bunks, Users, Admins, History, with icons and the
  signed-in admin at the bottom) replaces the top bar, and the content uses
  the whole width of the screen instead of one narrow column.
- Home fits one screen: the date, the greeting and the three numbers across
  the top, the four jobs in one row, the bunks as a grid of tiles, and a
  "Need a look" list beside them that opens the bunk.
- Bunks and Users are grids of cards (three across on a wide screen); each bunk
  card shows owner, team, days of entries and when it was added. Add a new bunk
  shows its three parts side by side. Users and Admins keep their forms beside
  the list.
- A laptop (1366 px) keeps the four jobs in one row; on a phone the sidebar
  becomes a bar across the top and everything stacks.

### 17 December (v1.8.0) — two logins per bunk, and Add slip keeps your typing

**Admin and Manager.** Each bunk now has two kinds of login. Subsel's admin
console stays the super admin above them.

- **Admin**: everything, as before: Dashboard, Sales Entry, Oil Sales, Stock,
  Expenses, PL Reports, Credit, Settings, and revising rates.
- **Manager**: runs the day. Sales Entry, Oil Sales, Stock, Expenses and
  Credit. They can see the rate board but cannot revise it. There is no
  Dashboard, PL Reports, Settings or Activity log, and a manager signs in
  straight to Sales Entry.
- No database change. On screen, the database's `owner` and `manager` roles
  both read "Admin", and `operator` reads "Manager". So every existing manager
  is now an Admin and every existing operator is now a Manager, with the same
  limits operators had (entries for today and yesterday only, no deleting
  closed records).
- In the admin console a worker's job is either Manager or Admin. The bunk's
  owner shows as "Admin · owner". Messages say "an admin" instead of "the
  owner or a manager".
- The "Operator / cashier" field on a shift is the person at the pump. It is
  unchanged.

**Add slip no longer wipes the shift.** Readings, cash, UPI and names typed on
Sales Entry stay put when a credit slip is added or removed. They clear on
Save or Clear, or when you move to another day or shift.

Tests: `test/role-e2e.mjs` (12 checks) and `test/draft-e2e.mjs` (10 checks) are
new. All other suites have been updated and pass.

### 17 December, later (v1.8.1) — managers see PL Reports and Settings

- A Manager login now also has **PL Reports** and **Settings**. The Dashboard
  is still only for the Admin.
- In Settings a manager can see everything but cannot change it. Every field
  is locked and the Save, Add and Delete buttons (bunk details, products,
  tanks, nozzles, oils) are not shown. The activity log stays admin-only.
- `test/role-e2e.mjs` now checks this (15 checks). All suites pass.

### 17 December, evening (v1.9.0) — the tracker sheet

**Run `supabase/fixes_tracker.sql` after deploying** (after `fixes_dec.sql`).
Until it is run everything saves as before and the new fields stay off; the
admin's dashboard says which file to run. It is safe to run twice.

Overview sheet
- **O-1** Expenses count in the totals: a cash expense paid from a shift's
  drawer is added to that shift's *Accounted*, so the short / excess is right.
- **O-2** The Admin login has Dashboard and reports, Sales Entry, a new
  **Customers** tab, Credit and Settings (account setup).
- **O-3** Credit limit: the credit sale form shows what the customer will owe
  against the limit as it is typed, and warns near (80%) and over; Credit,
  Customers and the dashboard list accounts over or near their limit. A
  Manager still cannot go over; an Admin confirms.
- **O-4** Daily sales report: one row a day with every figure, under PL Reports.
- **O-5** Oil sales are in Total Sales (dashboard, day PDF) and in the P&L,
  with the cost of oils sold.
- **O-6** Vehicle stock: on hold, as marked.

Functionality sheet
- **F-1** Vehicle stock: on hold.
- **F-2** Credit sale: pick the customer and their vehicles come up (or type
  another); bill no., indent no., a custom rate, status (Pending / Billed /
  Paid) and comments.
- **F-3** "+ Add expense type" on the Expenses tab, for the Manager too.
- **F-4** Credit sales report for any start and end date.
- **F-5** PL exports (P&L, day book, every report) read the whole period first;
  they used to carry only the days already on screen — often just today.
- **F-6, F-12** Daily sales records table on Sales Entry: date, litres, total,
  collected, credit, expenses, short / excess, Open / Closed, closed on, and a
  comment per day.
- **F-7** Oil Sales list: Unit price, Stock, Quantity and Add to cart.
- **F-8, F-17** Expenses section on Sales Entry; the meter shows Due,
  Collected, Credit, **Expenses**, Accounted. ₹1,84,000 due with ₹2,000 paid
  out and ₹1,82,000 handed over is in balance.
- **F-9, F-18** Collections: Card is now **Paytm** and UPI is **CCMS / HP Pay**
  (the same columns, renamed; old shifts keep their figures).
- **F-10** Dashboard report tiles: today's sales, daily oil sales, daily
  petroleum cost, monthly sales, price report, tanks report — each opens the
  full report.
- **F-11** Reports with Export CSV for any period: expenses, daily sales, daily
  sales by product, oil sales by product, credit sales (plus petroleum cost,
  monthly, price and tanks).
- **F-13** Credit management: payments, export, address / email / vehicles,
  limit warning.
- **F-14** Customers tab: add, view, edit (Admin); view (Manager).
- **F-15** Products, tanks, nozzles, oils and their prices: already in
  Settings for the Admin.
- **F-16** Day report PDF: *Oils products sales* (Name, Total Amount, Total
  Discount) and *Invoice product details* (Product, Unit Price, Quantity,
  Total Amount, Available Stock).
- **F-19** Cash closure on each shift: Starting balance, Total available cash,
  Actual cash on hand, Excess / shortage.
- **F-20** Opening balance and outstanding on Customers; a payment records who
  received it and opens that day's closure; oil bills take a split payment
  (Cash + Card + UPI + Others + Credit), customer email, cashier and discount
  %; the bills list totals each tender.

Also
- **Pagination** (20 a page) on every report and on the customer lists, with
  totals always for the whole list.
- The day report PDF printed the wrong day after a payment receipt had been
  opened. Fixed.
- New: `test/tracker-e2e.mjs` (72 checks), `supabase/test_fixes_tracker.sql`
  (32 checks). All other suites updated and passing.

### 17 December, night (v1.9.1) — oil list pages

- Oil Sales: the oil list and the bills list now page 15 at a time; the search
  looks through every oil, not only the page on screen.
- Adding oil stock on a database with the first December version of
  add_oil_stock() now says to run the latest fixes_dec.sql again, instead of
  saying the December update was never run.

### 18 December (v2.0.0) — the Manager runs the bunk, Close day, oil purchase cart

**Run `supabase/fixes_v2.sql` after deploying** (after `fixes_tracker.sql`).
Until it is run the app behaves as 1.9.1.

1. **The Manager edits Settings like an Admin**: bunk details, shifts,
   expense types, products, rates (Revise rates), tanks, nozzles, opening
   stock, oils and oil stock. Team and activity log stay with the Admin.
2. **Close day.** A bar on Sales Entry shows whether the day is open or
   closed. The Manager presses **Close day** at the end of the day; the popup
   sums the day first and asks for every shift to be closed. After that,
   nothing dated that day — shifts, credit, payments, expenses, stock, dips,
   oil bills, oil purchases, rates — can be added, changed or removed from a
   Manager login. The screen says "Contact admin to make changes", and the
   database refuses it too. The Admin can still change the day and can
   **Reopen** it. The Manager still works on today and yesterday only.
3. **Oil purchase cart.** Oil Sales → **Purchase**: each oil with its last
   purchase rate and stock; type pieces and rate, **Add to cart**. **Proceed
   to purchase** opens a popup with supplier, supplier bill no., the items
   with GST, taxable value, GST, bill total, **payment mode** (Cash, Credit,
   UPI, Bank transfer, Cheque), amount paid and the balance owed. Saving adds
   the stock, updates the purchase rate, puts the lines on the day's purchase
   invoice and lists the bill (PB-n) with its totals. Where the amounts show:
   - Cash paid: *Less: oil purchases paid in cash* in the cash book.
   - UPI / bank / cheque paid: taken off *Into the bank today*.
   - Credit: owed to the supplier, shown as Balance.
   - New **Oil purchases** report; an *Oil purchases* section on the day PDF.
   A bill can be cancelled while its pieces are still in stock.
4. **Fuel donut**: hovering a slice or its legend row shows the fuel, litres
   and share.
5. **Credit sales report**: filter by customer (also in the CSV).
6. **Credit sale**: the Status field is removed (form, lists, report, PDF).

Found and fixed in the end-to-end test pass
- Oil counter sales paid in cash were not in the cash book, and UPI / card
  oil sales were not in *Into the bank today*. Both are now counted.
- The sales chart tooltip used different colours from the bars.
- A loss showed as ₹-880; it now reads −₹880.
- The daily table and daily report now call a day Closed when it is closed
  (Close day), not merely when its shifts are.

Tests: `test/v2-e2e.mjs` (46 checks, every figure of a day worked through)
and `supabase/test_fixes_v2.sql` (46 checks). The older suites check the
Manager as before v2 and run against a database without it.

### 18 December (v2.0.1) — oil purchases on PL Reports

- PL Reports → Collections now lists the period's oil purchases: the bill
  total, what was paid and what is owed to suppliers, with a button to the
  Oil purchase report. A purchase is stock, not a sale or a cost, so it is
  not in Bills (those are counter sales) or in the P&L until the oil is sold.

### 18 December (v2.0.2) — tracker fixes
1. PL Reports period filter (used for Export PDF / CSV): From and To dates cannot be future dates. The date pickers stop at today, and a typed future date is refused with "From date cannot be a future date." From after To is refused too.
2. Removed the "Switch bunk" button from the side menu. (The "Choose another bunk" button on the "Could not open this bunk" error screen stays, so a user is never stuck.)
No SQL changes.
