// @vitest-environment jsdom
import { describe, expect, it } from "vitest"
import { sanitizeThemeHtml } from "./theme-sanitize"

describe("sanitizeThemeHtml", () => {
  it("keeps a theme document: doctype, styles, fonts, images and links", () => {
    const html = sanitizeThemeHtml(
      '<!doctype html><html><head><meta charset="utf-8"><meta name="color:Accent" content="#f59e0b"><link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Anton&display=swap"><style>a > b { color: #fff }</style></head><body><h1 class="x">Band</h1><img src="https://img.example/a.jpg" alt=""><a href="/" target="_top">GigList</a></body></html>',
    )
    expect(html).toMatch(/^<!DOCTYPE html>/)
    expect(html).toContain("a > b { color: #fff }")
    expect(html).toContain("fonts.googleapis.com")
    expect(html).toContain('<meta name="color:Accent" content="#f59e0b">')
    expect(html).toContain('<img src="https://img.example/a.jpg" alt="">')
    expect(html).toContain('<a href="/" target="_top">GigList</a>')
  })

  it("strips the band's own code: scripts, handlers, frames and script links", () => {
    const html = sanitizeThemeHtml(
      [
        '<body onload="steal()">',
        "<script>document.body.dataset.ran = 'yes'</script>",
        '<h1 onclick="steal()">Hi</h1>',
        '<a href="javascript:steal()">click</a>',
        '<img src="x" onerror="steal()">',
        '<iframe src="https://evil.example" srcdoc="<script>steal()</script>"></iframe>',
        '<svg><script>steal()</script><a xlink:href="javascript:steal()"><text>x</text></a></svg>',
        '<meta http-equiv="refresh" content="0; url=https://evil.example">',
        '<meta http-equiv="content-security-policy" content="default-src *">',
        '<form action="javascript:steal()"><input formaction="javascript:steal()"></form>',
        "</body>",
      ].join(""),
    )
    expect(html).not.toContain("<script")
    expect(html).not.toContain("steal()")
    expect(html).not.toContain("onload")
    expect(html).not.toContain("onerror")
    expect(html).not.toContain("javascript:")
    expect(html).not.toContain("<iframe")
    expect(html).not.toContain("refresh")
    expect(html).not.toContain("content-security-policy")
    expect(html).toContain("<h1>Hi</h1>")
  })

  it("blocks noscript comment mXSS, control-char javascript URLs, and foreign-content style breakouts", () => {
    const noscript = sanitizeThemeHtml("<noscript><!-- </noscript><script>alert(1)</script> --></noscript><p>safe</p>")
    expect(noscript).not.toContain("<script")
    expect(noscript).not.toContain("alert(1)")
    expect(noscript).not.toContain("<noscript")
    expect(noscript).toContain("<p>safe</p>")

    const obfuscated = sanitizeThemeHtml(
      [
        '<a href="java&#9;script:alert(1)">tab</a>',
        '<a href="&#10;java&#13;script:alert(1)">newline</a>',
        '<a href="&#x01;javascript:alert(1)">c0</a>',
        '<div style="background: url(java&#9;script:alert(1))">css</div>',
        '<svg><style><img src="x" onerror="alert(1)"></style></svg>',
      ].join(""),
    )
    expect(obfuscated).not.toContain("alert(1)")
    expect(obfuscated).not.toContain("onerror")
    expect(obfuscated).not.toContain("href=")
    expect(obfuscated).not.toContain("style=")
  })

  it("keeps a provider player, rebuilt as ours, and drops other iframes", () => {
    const html = sanitizeThemeHtml(
      '<iframe src="https://www.youtube.com/embed/dQw4w9WgXcQ" onload="steal()" width="9999"></iframe><iframe src="https://open.spotify.com/embed/track/4uLU6hMCjMI75M1A2tKUQC"></iframe><iframe src="https://evil.example/embed"></iframe>',
    )
    expect(html).toContain('<div class="embed embed-youtube">')
    expect(html).toContain('src="https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ"')
    expect(html).toContain('<div class="embed embed-spotify">')
    expect(html).not.toContain("evil.example")
    expect(html).not.toContain("steal()")
    expect(html).not.toContain('width="9999"')
  })

  it("keeps an avatar object with a hosted picture, and its fallback without one", () => {
    expect(sanitizeThemeHtml('<object class="avatar" data="https://img.example/bo.png"><span>B</span></object>')).toContain(
      '<object class="avatar" data="https://img.example/bo.png"><span>B</span></object>',
    )
    const dropped = sanitizeThemeHtml('<object data="data:text/html,<script>steal()</script>"><span>B</span></object>')
    expect(dropped).toBe("<span>B</span>")
  })

  it("does not let escaped text become markup, but leaves CSS alone", () => {
    const html = sanitizeThemeHtml("<style>a > b { content: '&gt;' }</style><p>&lt;script&gt; &amp; co</p>")
    expect(html).toContain("a > b")
    expect(html).toContain("<p>&lt;script&gt; &amp; co</p>")
    expect(html).not.toContain("<script>")
  })

  it("allows raster data images on img src and rejects SVG data images", () => {
    const raster = sanitizeThemeHtml('<img src="data:image/png;base64,iVBORw0KGgo=" alt="">')
    expect(raster).toContain("data:image/png;base64,")
    const svg = sanitizeThemeHtml('<img src="data:image/svg+xml,<svg onload=alert(1)>" alt="">')
    expect(svg).not.toContain("data:image/svg+xml")
    expect(svg).not.toContain("alert(1)")
  })

  it("keeps a style block whose CSS contains <, escaped so it cannot end the block", () => {
    const html = sanitizeThemeHtml(
      '<!doctype html><html><head><style><!--\n.a { color: red }\n--></style><style>.b::after { content: "<b>new</b>" }</style></head><body></body></html>',
    )
    expect(html).toContain(".a { color: red }")
    expect(html).toContain('.b::after { content: "\\3C b>new\\3C /b>" }')
    expect(html).not.toContain("<!--")
  })

  it("keeps id and name values that are also DOM property names", () => {
    const html = sanitizeThemeHtml('<h1 id="title">Band</h1><a name="links">x</a><section id="location">y</section>')
    expect(html).toContain('<h1 id="title">')
    expect(html).toContain('<a name="links">')
    expect(html).toContain('<section id="location">')
  })

  it("keeps referrerpolicy, meta property, SVG use and custom elements", () => {
    const html = sanitizeThemeHtml(
      '<!doctype html><html><head><meta property="og:title" content="Band: on tour"></head><body><img src="https://img.example/a.jpg" referrerpolicy="no-referrer"><svg><symbol id="i"><path d="M0 0"></path></symbol><use href="#i"></use></svg><band-card tone="dark"><p>hi</p></band-card></body></html>',
    )
    expect(html).toContain('<meta property="og:title" content="Band: on tour">')
    expect(html).toContain('referrerpolicy="no-referrer"')
    expect(html).toContain('<use href="#i"></use>')
    expect(html).toContain('<band-card tone="dark"><p>hi</p></band-card>')
  })

  it("still strips code from the elements and attributes it keeps", () => {
    const html = sanitizeThemeHtml(
      [
        '<band-card onclick="steal()" style="background: url(javascript:steal())">',
        "<script>steal()</script>",
        '<a id="title" href="java\tscript:steal()">tab</a>',
        '<img src="x" onerror="steal()">',
        "</band-card>",
        '<svg><use href="data:image/svg+xml,<svg onload=steal()>"></use><use xlink:href="java&#9;script:steal()"></use></svg>',
      ].join(""),
    )
    expect(html).toContain("<band-card>")
    expect(html).not.toContain("steal()")
    expect(html).not.toContain("<script")
    expect(html).not.toContain("onerror")
    expect(html).not.toContain("href=")
  })
})
