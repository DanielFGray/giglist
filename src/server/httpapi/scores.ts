import { HttpApiBuilder } from "effect/http-api"
import { Effect } from "effect"
import { Charts } from "../services/charts"
import { ScoreDrafter } from "../services/draftChart"
import { chartRefused, chartRejected } from "./charts"
import { asSignedIn, requireSession } from "./scope"
import { ChartForbidden } from "../../api/charts"
import { GigListApi } from "../../api/contracts"

const unauthorized = () => new ChartForbidden({ message: "You must be signed in" })
const asMember = asSignedIn(unauthorized)

export const ScoresApiGroupLive = HttpApiBuilder.group(GigListApi, "scores", (handlers) =>
  handlers
    .handle("uploadScore", ({ query, payload }) =>
      // The file is read before the transaction opens, so a slow one holds no database connection.
      ScoreDrafter.use((drafter) => drafter.draft(payload)).pipe(
        requireSession(unauthorized),
        Effect.flatMap((draft) => Charts.use((charts) => charts.uploadScore(query, payload, draft)).pipe(asMember)),
        Effect.catchTags({ ChartRefused: chartRefused, ChartRejected: chartRejected }),
      ),
    )
    .handle("scoreFile", ({ params: { revisionId } }) =>
      Charts.use((charts) => charts.scoreFile(revisionId)).pipe(asMember, Effect.catchTags({ ChartRefused: chartRefused })),
    ),
)
