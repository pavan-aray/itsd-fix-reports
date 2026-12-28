# Manual review of the ten unsupported section matches

[Original results](long-results.json) · [Question and passage viewer](long-comparison.html) · [Original experiment](LONG.md)

The original section cutoff returned ten of the twelve unsupported questions on related topics in the held-out set. It rejected all twelve unrelated questions. I checked the two returned sections for each of the ten and the relevant procedure where retrieval went off topic. All ten should be held. The question IDs below refer to fictional fixtures.

| ID | Score | Request | What the retrieved article actually says | Missing support |
| --- | ---: | --- | --- | --- |
| a017 | .5092 | Weekly reading report by employee and topic | Internal reader access covers selecting topics, adding a reader and checking the affected headcount. | Permission to read gives no evidence of who actually read something. There is no reporting schedule. |
| a023 | .4806 | Watermark a copy with a visitor handle | Visitor releases can be previewed and matched to an accepted invitation. | The handle identifies an invitation. There is no operation that marks the copy. |
| a029 | .4909 | Extend the desktop timeout for a night shift | Renewing a session restores access. Resuming the work timer can exclude time lost during a session gap. | Neither step changes the timeout policy or duration. |
| d017 | .5026 | Bill a print job to a different project | Secure printing checks a building code and releases selected jobs with a badge. | The code selects the physical location. Charging a project requires a separate billing instruction. |
| d029 | .5107 | Redirect a drawing tablet into a remote session | The guide refreshes the picture, distinguishes a slow drawing operation from a frozen view and reconnects a viewer. | A drawing operation gives no instructions for connecting an input device. |
| d035 | .4859 | Transfer a pool reservation to a colleague | The article transfers a mailbox reminder. The separate pool article covers requesting, rescheduling a waiting request and starting a desktop. | The retrieved object is wrong. Neither article transfers an assigned reservation. |
| c017 | .5120 | Assign team messages automatically in rotation | A teammate can return work to the queue or choose a colleague. | Manual assignment does not configure a rotating rule. |
| c023 | .5093 | Export a monthly list of frequent correspondents | The delegate can reply and file sent copies for the owner. | Filing messages supplies no report, ranking or export procedure. |
| c029 | .4974 | Schedule a file comparison every Friday | The calendar guide schedules recurring meetings. The version guide describes comparing revisions by hand. | Neither article schedules comparisons. Combining unrelated instructions would invent a feature. |
| c035 | .6313 | Restore a document after its recovery entry expires | The recovery bin permits restoration while the file remains listed and displays the last recovery date. | The requested time falls outside the documented window. No post-expiry procedure is given. |

Two matches selected the wrong procedure entirely. Eight matched the broad topic but lacked an operation or required condition. The strongest false match was the expiry case. A stricter cosine cutoff would suppress many real answers. The experiment needs an independent check against source text, a way to handle additional conditions and a review path that retains the original candidates.

These ten cases are diagnostic examples. They are excluded from fresh evaluation. A review decision means the available evidence is insufficient to mark the request covered. It does not establish that a feature is impossible or that no other document covers it.
