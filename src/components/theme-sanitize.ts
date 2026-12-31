import DOMPurify from "dompurify"
import { embedForUrl, embedHtml, type Embed } from "./description"

/**
 * What a band's theme HTML may keep once the page frame allows scripts
 * (docs/adr/0010). The scripts are allowed only so provider players can run
 * inside their own frames; the band's theme still may not run code, so this
 * strips it before the document reaches the frame:
 *
 * - `<script>`, `<noscript>`, `<frame>`, `<frameset>`, `<base>`, `<embed>`,
 *   `<noembed>`, `<noframes>`, `<template>`, refresh/policy `<meta>` and every
 *   other `<iframe>` go, tags and contents together.
 * - An `<iframe>` whose `src` is a known provider's player stays, rebuilt by
 *   `embedHtml` from the validated post id — a theme can write one by hand
 *   and gets ours, with our sandbox, or nothing.
 * - `on*` handlers, `srcdoc`, and `javascript:`/`vbscript:`/`data:text/html`
 *   links (including ASCII whitespace / control-character obfuscation) go.
 *   An `<object>` keeps only an http(s) picture `data`, else the tag goes and
 *   its fallback content (a member's initial) stays.
 *
 * Everything else — styles, fonts, images, links, inline `style` without a
 * script URL — prints as written. Borrowed: sanitized with DOMPurify
 * <https://github.com/cure53/DOMPurify> using the browser's own HTML5 parser
 * (see ATTRIBUTIONS.md) so parser differentials and mXSS vectors such as
 * `<noscript>` comments or foreign-content `<style>` cannot bypass the policy.
 */

const FORBID_TAGS = [
  "script",
  "noscript",
  "frame",
  "frameset",
  "base",
  "embed",
  "keygen",
  "isindex",
  "noembed",
  "noframes",
  "template",
]

const ADD_TAGS = ["link", "meta", "style", "object", "iframe", "use"]
const ADD_ATTR = ["target", "charset", "data", "rel", "content", "name", "property", "referrerpolicy"]
/** Never links, though `og:title` or "Tour: dates" reads like one with an unknown scheme. */
const TEXT_ATTRS = ["content", "property"]
/** A theme may name its own elements and attributes; `on*` handlers stay out. */
const CUSTOM_ELEMENT_HANDLING = { tagNameCheck: /^[a-z][.\w]*-[-.\w]*$/, attributeNameCheck: /^(?!on)/ }
const URL_ATTRS = new Set([
  "href",
  "src",
  "data",
  "action",
  "formaction",
  "poster",
  "cite",
  "background",
  "longdesc",
  "usemap",
  "profile",
])

/** Strip ASCII whitespace and C0 controls that browsers ignore when parsing URL schemes. */
const stripUrlControls = (value: string): string => value.replace(/[\u0000-\u0020\u007f]+/g, "")

/** Whether an `<object data="...">` points to an http(s) resource. */
function isHttpUrl(value: string): boolean {
  const normalized = value.trim()
  if (normalized === "") return false
  try {
    const parsed = new URL(stripUrlControls(normalized))
    return parsed.protocol === "http:" || parsed.protocol === "https:"
  } catch {
    return false
  }
}

/** Whether a link or source URL is safe to emit. */
function safeUrl(attr: string, tag: string, value: string): boolean {
  const stripped = stripUrlControls(value)
  if (stripped === "" || stripped.startsWith("#")) return true
  const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(stripped)?.[1]?.toLowerCase()
  if (scheme === undefined) return true // relative or protocol-relative
  if (scheme === "http" || scheme === "https") return true
  if ((scheme === "mailto" || scheme === "tel") && attr === "href") return true
  // An inline picture, in an <img> only: a document or SVG here could run code in an <object>.
  if (scheme === "data" && tag === "img" && attr === "src") {
    return /^data:image\/(png|gif|jpe?g|webp|avif);/i.test(stripped)
  }
  return false
}

function safeStyle(value: string): boolean {
  const collapsed = stripUrlControls(value)
  return !/(expression\(|javascript:|vbscript:|-moz-binding|behavior:|url\(['"]?(javascript:|vbscript:|data:text))/i.test(
    collapsed,
  )
}

const isHtmlElement = (node: Node): node is Element =>
  node.nodeType === 1 && (node as Element).namespaceURI === "http://www.w3.org/1999/xhtml"

/** A filled-in theme document with the band's own code stripped; provider players survive. */
export function sanitizeThemeHtml(source: string): string {
  const hasDoctype = /^\s*<!doctype\s+html\b[^>]*>/i.test(source)
  const isFullDocument = hasDoctype || /<(html|head|body)\b/i.test(source)
  const embeds = new Map<string, Embed>()
  let nextEmbedId = 0

  const uponElement = (node: Node) => {
    if (!isHtmlElement(node)) return
    const tag = node.localName

    // DOMPurify removes a whole element whose text looks like markup, which CSS
    // may do inside a string. `\3C ` is the CSS escape for `<`. The `<!--` that
    // old themes wrap CSS in is ignored by CSS, and escaped it would not be.
    if (tag === "style") {
      node.textContent = (node.textContent ?? "").replaceAll("<!--", " ").replace(/<(?=[/\w!])/g, "\\3C ")
      return
    }

    if (tag === "meta") {
      const equiv = node.getAttribute("http-equiv")
      if (equiv !== null) {
        const lower = equiv.trim().toLowerCase()
        if (lower === "refresh" || lower === "content-security-policy") {
          node.parentNode?.removeChild(node)
        }
      }
      return
    }

    if (tag === "link") {
      const rel = (node.getAttribute("rel") ?? "").trim().toLowerCase()
      const href = node.getAttribute("href") ?? ""
      if (rel === "import" || (href !== "" && !safeUrl("href", tag, href))) {
        node.parentNode?.removeChild(node)
      }
      return
    }

    if (tag === "iframe") {
      const embed = embedForUrl(node.getAttribute("src") ?? "")
      if (embed) {
        const key = String(nextEmbedId++)
        embeds.set(key, embed)
        const placeholder = node.ownerDocument.createElement("span")
        placeholder.setAttribute("data-giglist-embed", key)
        node.parentNode?.replaceChild(placeholder, node)
      } else {
        node.parentNode?.removeChild(node)
      }
    }
  }

  const uponAttribute = (node: Element, data: { attrName: string; attrValue: string; keepAttr: boolean }) => {
    const attr = data.attrName.toLowerCase()
    const tag = node.localName
    if (attr === "srcdoc" || attr === "http-equiv") {
      data.keepAttr = false
      return
    }
    const local = attr.split(":").at(-1)!
    if (URL_ATTRS.has(local) && !safeUrl(local, tag, data.attrValue)) {
      data.keepAttr = false
      return
    }
    if (attr === "style" && !safeStyle(data.attrValue)) {
      data.keepAttr = false
    }
  }

  DOMPurify.addHook("uponSanitizeElement", uponElement)
  DOMPurify.addHook("uponSanitizeAttribute", uponAttribute)
  let output: string
  try {
    const sanitized = DOMPurify.sanitize(source, {
      WHOLE_DOCUMENT: isFullDocument,
      FORCE_BODY: !isFullDocument,
      ADD_TAGS,
      ADD_ATTR,
      ADD_URI_SAFE_ATTR: TEXT_ATTRS,
      FORBID_TAGS,
      CUSTOM_ELEMENT_HANDLING,
      // Off, so `id="title"` or `name="links"` survive: it guards a page's scripts
      // against DOM clobbering, and a sanitized theme has none.
      SANITIZE_DOM: false,
      FORBID_CONTENTS: ["script", "noscript", "noembed", "noframes", "template"],
      RETURN_DOM: true,
    })
    if (!sanitized) return ""

    // Unwrap `<object>` elements without a valid http(s) data URL so fallback content remains.
    for (const obj of Array.from(sanitized.querySelectorAll("object"))) {
      if (!isHttpUrl(obj.getAttribute("data") ?? "")) {
        const parent = obj.parentNode
        if (parent) {
          while (obj.firstChild) parent.insertBefore(obj.firstChild, obj)
          parent.removeChild(obj)
        }
      }
    }

    // Safety net: remove any iframe that survived sanitization before inserting our rebuilt embeds.
    for (const frame of Array.from(sanitized.querySelectorAll("iframe"))) {
      frame.remove()
    }

    // Re-insert rebuilt provider player iframes after DOMPurify finishes.
    for (const marker of Array.from(sanitized.querySelectorAll("span[data-giglist-embed]"))) {
      const key = marker.getAttribute("data-giglist-embed")
      const embed = key !== null ? embeds.get(key) : undefined
      if (embed) {
        const holder = (sanitized.ownerDocument ?? document).createElement("div")
        holder.innerHTML = embedHtml(embed)
        if (holder.firstChild) marker.replaceWith(holder.firstChild)
        else marker.remove()
      } else {
        marker.remove()
      }
    }

    if (isFullDocument) {
      const docEl = (sanitized as unknown as Document).documentElement ?? sanitized
      output = (hasDoctype ? "<!DOCTYPE html>" : "") + (docEl as Element).outerHTML
    } else {
      output = sanitized.innerHTML
    }
  } finally {
    DOMPurify.removeHook("uponSanitizeElement")
    DOMPurify.removeHook("uponSanitizeAttribute")
  }

  return output
}
