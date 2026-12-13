// The reader's draft notes on a merge request, read in one request by the comments read and by a
// review's submission alike. GitLab's draft_notes list isn't paginated: it answers every draft at
// once and ignores `page` and `per_page`, so paging it as other lists are would read the same drafts
// again and again, forever once the reader has a page's worth.
import { z } from "zod";
import { restEndpoint, type Segment } from "../endpoint.ts";
import { glabApi } from "../glab-api.ts";
import { draftNoteSchema, type DraftNote } from "./notes.ts";

/** Every draft the reader has on the merge request `mr` names. */
export const readDraftNotes = (host: string, mr: Segment[]): Promise<DraftNote[]> => glabApi(host, [restEndpoint([...mr, "draft_notes"])], z.array(draftNoteSchema).parse);
