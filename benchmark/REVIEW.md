# Review of all 16 original first-place misses

I compared each question with the expected procedure and the article returned first. All 16 expected articles were defensible. Some instructions require additional checks before they can be given to the employee. No labels changed. The revised hybrid returned 14 of these articles first and the other two second. It kept all 74 previous first-place successes.

The original fusion used equal weights. At a rank constant of 60, even two tenth-place votes earned 2/70, more than a single first-place vote at 1/61. The formula discarded the size of the similarity gap.

- **Six missing keyword candidates** — q002, q006, q014, q028, q046 and q052. Passage cosine put the correct page first on each. BM25 omitted it from the top ten.
- **Four weak keyword ranks** — q022, q032, q066 and q072. A lower keyword rank pushed the best semantic hit down.
- **Six shared errors** — q016, q048, q075, q077, q082 and q086. Both lists ranked the old winner above the expected page. A change to positive rank weights alone could not reverse that order. The additional whole-article signal recovered four of them.

The original hybrid also recovered q024 and q034 from passage cosine's errors. The old score for q034 was tied between articles with swapped first and second ranks. Its first place depended on the ID tie-breaker. The revised hybrid retrieved both correct articles first.

## Expected article ranks

A smaller number is better. See the [interactive comparison](comparison.html) for full candidate lists.

| Query | Expected article | BM25 | Passage cosine | Original hybrid | Revised hybrid |
| --- | --- | ---: | ---: | ---: | ---: |
| [q002](#q002) | Move sign-in approvals to a replacement phone | Outside 10 | 1 | 3 | 1 |
| [q006](#q006) | Restore delayed approval notifications on a sleeping phone | Outside 10 | 1 | 4 | 1 |
| [q014](#q014) | Sponsor temporary guest Wi-Fi for a visitor | Outside 10 | 1 | 3 | 1 |
| [q016](#q016) | IT only · Triage a wireless outage in one seating area | 9 | 2 | 3 | 1 |
| [q022](#q022) | Set two-sided printing for portrait pages that turn like a book | 7 | 1 | 3 | 1 |
| [q028](#q028) | Allow microphone access for a meeting in a browser tab | Outside 10 | 1 | 4 | 1 |
| [q032](#q032) | IT only · Investigate an offline meeting room console | 6 | 1 | 2 | 1 |
| [q046](#q046) | Schedule automatic absence replies for personal email | Outside 10 | 1 | 6 | 1 |
| [q048](#q048) | IT only · Provision a new shared mailbox | 7 | 2 | 2 | 1 |
| [q052](#q052) | Cancel all future meetings in a recurring series | Outside 10 | 1 | 2 | 1 |
| [q066](#q066) | Install an approved app on a managed laptop | 3 | 1 | 2 | 1 |
| [q072](#q072) | IT only · Publish an approved laptop app to a pilot group | 4 | 1 | 2 | 1 |
| [q075](#q075) | Join the employee wireless network from a personal phone | 9 | 3 | 5 | 2 |
| [q077](#q077) | Release held print jobs without a staff badge | 7 | 3 | 4 | 1 |
| [q082](#q082) | Restore an earlier version of an overwritten document | 2 | 5 | 3 | 2 |
| [q086](#q086) | Cancel all future meetings in a recurring series | 3 | 2 | 2 | 1 |

## Remaining misses

- **q075** — The employee’s own phone still loses to the visitor Wi-Fi article. The guest network is a distraction.
- **q082** — A report with saved changes still loses to the deleted-file article. Restoring a prior version is the right action.
- **h071, fresh set** — The mail team needs to provision a new group mailbox, apply membership and test delivery. The revised hybrid puts opening an existing mailbox first and provisioning second. Whole-article cosine ranks provisioning first. The ranking stayed frozen after this observation.

## Question-by-question findings

<a id="q002"></a>

### q002 · Move sign-in approvals to a replacement phone

> I upgraded my mobile and can still tap yes on the old one. How do I switch over?

**Original first result** — Install a work app on a company phone

The old phone can still approve sign-in. The employee needs to transfer approvals to a replacement. Installing a work app leaves the approval method unchanged.

The expected article ranked 3 originally and 1 after the revision.

<a id="q006"></a>

### q006 · Restore delayed approval notifications on a sleeping phone

> Nothing buzzes when I log in until I wake my mobile and bring the authenticator to the front.

**Original first result** — Move sign-in approvals to a replacement phone

The phone is already enrolled. Prompts arrive only when the app opens, which points to delayed notifications and background activity. No device transfer is needed.

The expected article ranked 4 originally and 1 after the revision.

<a id="q014"></a>

### q014 · Sponsor temporary guest Wi-Fi for a visitor

> Someone from outside the company is coming in for a demo. How can I arrange internet for them just for the afternoon?

**Original first result** — Reconnect a managed laptop to staff Wi-Fi after a profile update

An employee is arranging access for a visitor for one afternoon. A guest sponsorship has an expiry. Repairing an employee laptop profile cannot grant visitor access.

The expected article ranked 3 originally and 1 after the revision.

<a id="q016"></a>

### q016 · IT only · Triage a wireless outage in one seating area

> I'm on the connectivity team. Every device along a single bank of desks has lost Wi-Fi, but everyone across the aisle is fine. What should we check?

**Original first result** — Reconnect a managed laptop to staff Wi-Fi after a profile update

A support technician sees multiple devices failing together in a single seating area. Adjacent desks still work. Investigate local wireless coverage before attempting a profile repair on one laptop.

The expected article ranked 3 originally and 1 after the revision.

<a id="q022"></a>

### q022 · Set two-sided printing for portrait pages that turn like a book

> The backs of my upright handouts are upside down when I flip them from right to left. What should I change?

**Original first result** — Move sign-in approvals to a replacement phone

The backs of portrait handouts flip upside down. The long-edge printing procedure explains the orientation. The phone-transfer article shares incidental wording about a change.

The expected article ranked 3 originally and 1 after the revision.

<a id="q028"></a>

### q028 · Allow microphone access for a meeting in a browser tab

> I clicked deny when the call website asked to use my mic. How can I undo that?

**Original first result** — Request account recovery after losing the only approval device

A meeting website was denied access to the microphone. The fix belongs in browser site permissions. Account recovery cannot grant a microphone permission.

The expected article ranked 4 originally and 1 after the revision.

<a id="q032"></a>

### q032 · IT only · Investigate an offline meeting room console

> I'm the onsite AV tech. The fixed touchscreen on the table has lost its link and nobody can start a call from it. Where should I look first?

**Original first result** — Request account recovery after losing the only approval device

An AV technician is investigating a disconnected table controller. Check the room console and its paired computer. Words about calls, links and loss also occur in the unrelated account-recovery article.

The expected article ranked 2 originally and 1 after the revision.

<a id="q046"></a>

### q046 · Schedule automatic absence replies for personal email

> I'm on holiday next week. How do I tell everyone who writes to me when I'll be back without checking my inbox?

**Original first result** — Open an approved shared mailbox in webmail

The employee wants a return-date message to go out automatically during leave. Opening an existing shared mailbox does not schedule replies.

The expected article ranked 6 originally and 1 after the revision.

<a id="q048"></a>

### q048 · IT only · Provision a new shared mailbox

> I run mail services. A department has approval for its first group inbox. How do I create it and check that messages arrive?

**Original first result** — Open an approved shared mailbox in webmail

The administrator needs to create a department inbox and test delivery. The webmail instructions assume that the mailbox already exists and membership is approved.

The expected article ranked 2 originally and 1 after the revision.

<a id="q052"></a>

### q052 · Cancel all future meetings in a recurring series

> We're done with our weekly catch-ups. How do I stop the invites going forward while keeping a record of when we met?

**Original first result** — Schedule automatic absence replies for personal email

The employee wants to end a recurring series while keeping past meetings. The organizer can change the end date. An absence-reply schedule affects email only.

The expected article ranked 2 originally and 1 after the revision.

<a id="q066"></a>

### q066 · Install an approved app on a managed laptop

> I see the program I need in the company software list. How do I get it running on my work notebook?

**Original first result** — Install a work app on a company phone

The target is a work notebook. The employee needs the desktop catalog. The mobile store article also mentions getting a work app, but applies to a phone.

The expected article ranked 2 originally and 1 after the revision.

<a id="q072"></a>

### q072 · IT only · Publish an approved laptop app to a pilot group

> I manage endpoint rollouts. How do I make a packaged program available to a few testers before the rest of the company sees it?

**Original first result** — Install an approved app on a managed laptop

A deployment operator wants limited availability for testers before a rollout. Confirm desktop scope and package approval. Individual employees installing an already listed app cannot control distribution.

The expected article ranked 2 originally and 1 after the revision.

<a id="q075"></a>

### q075 · Join the employee wireless network from a personal phone

> I work here, but my phone is mine. Which Wi-Fi should I use when my work laptop is already connected and the lobby offers guest access?

**Original first result** — Sponsor temporary guest Wi-Fi for a visitor

The target is the employee’s own phone. The connected work laptop and advertised guest network are background details. The personal-device network applies.

The expected article ranked 5 originally and 2 after the revision.

<a id="q077"></a>

### q077 · Release held print jobs without a staff badge

> The copier says my document is waiting for collection, not stuck on my computer. I forgot my card today. Can I still get the printout?

**Original first result** — Cancel a stuck print job in the laptop queue

The job is ready for collection and the question explicitly excludes a stuck queue. Release without a badge requires a managed phone. Confirm that prerequisite before recommending it.

The expected article ranked 4 originally and 1 after the revision.

<a id="q082"></a>

### q082 · Restore an earlier version of an overwritten document

> The report is still in our shared folder, but I erased a section and saved. Can I get yesterday's copy back without looking in the trash?

**Original first result** — Request edit access to a read-only shared folder

The file still exists and the employee successfully saved an unwanted edit. Earlier revisions are in version history. There is no indication that the employee lacks edit permission or deleted the whole file.

The expected article ranked 3 originally and 2 after the revision.

<a id="q086"></a>

### q086 · Cancel all future meetings in a recurring series

> The whole project has ended. How do I free every upcoming room reservation in the repeating invite while preserving the old events?

**Original first result** — Change the room for one occurrence of a recurring meeting

The organizer needs to end all future reservations while retaining past entries. Changing the venue for one occurrence would leave the rest of the series in place.

The expected article ranked 2 originally and 1 after the revision.
