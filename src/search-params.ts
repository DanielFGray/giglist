import { stringifySearchWith } from "@tanstack/react-router"
import { Schema as S } from "effect"

/**
 * Query values reach the routes as the strings in the URL. The router's default
 * reads them as JSON, which turns an emailed token such as `12345678901234` or
 * `12e45678901234` into a number, and the digits are lost before a route sees
 * them. A route that wants another type decodes it in `validateSearch`.
 */
export const parseSearch = (search: string): Record<string, string> =>
  Object.fromEntries(new URLSearchParams(search))

/** The inverse of `parseSearch`: strings are written as they are, without JSON quotes. */
export const stringifySearch = stringifySearchWith(JSON.stringify)

/** An on/off query value: `true` from navigation, `"true"` from the URL. */
export const SearchFlag = S.Union([S.Literal(true), S.Literal("true").transform(true)])
