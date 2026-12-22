import { Schema } from "effect"
import { mailKind, queuedEmail } from "@danielfgray/stompbox/mail"

/**
 * The `send_email` jobs GigList queues, each with the MJML template under
 * `worker/templates/` and the variables that template reads. Security notices
 * (`notice: true`) bypass the per-address hourly cap.
 */
export const emailKinds = [
  mailKind("verify_email.mjml", {
    token: Schema.String,
    verifyLink: Schema.String,
    username: Schema.String,
    name: Schema.NullOr(Schema.String),
  }),
  mailKind("password_reset.mjml", {
    token: Schema.String,
    verifyLink: Schema.String,
  }),
  mailKind("delete_account.mjml", {
    token: Schema.String,
    deleteAccountLink: Schema.String,
  }),
  mailKind("password_reset_unregistered.mjml", {
    url: Schema.String,
  }),
  mailKind("account_activity.mjml", { actionDescription: Schema.String }, { notice: true }),
  mailKind("band_invite.mjml", {
    bandName: Schema.String,
    link: Schema.String,
  }),
] as const

export const QueuedEmail = queuedEmail(emailKinds)
export type QueuedEmail = typeof QueuedEmail.Type
