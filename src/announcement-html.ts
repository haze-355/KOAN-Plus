import type { DOMPurify } from "dompurify";
import { withoutInlineHandlers } from "./parser-html";

const CLE_ORIGIN = "https://www.cle.osaka-u.ac.jp";
const textStyles = ["color", "background-color", "font-weight", "font-style", "text-align", "text-decoration-line"];

function webUrl(value: string) {
  try {
    const url = new URL(value, CLE_ORIGIN);
    return url.protocol === "https:" || url.protocol === "http:" ? url : null;
  } catch {
    return null;
  }
}

/** Opening an announcement must not contact third parties, so external media become links. */
export function announcementHtml(createPurifier: DOMPurify, body: string) {
  // Media do not load in a detached document.
  const document = new DOMParser().parseFromString(withoutInlineHandlers(body), "text/html");
  for (const media of document.querySelectorAll("img, video[src], audio[src], source[src]")) {
    const url = webUrl(media.getAttribute("src") ?? "");
    if (media.localName === "img" && url?.origin === CLE_ORIGIN) {
      media.setAttribute("src", url.href);
      continue;
    }
    const label = media.getAttribute("alt")?.trim() || url?.href || "";
    const link = document.createElement(url && !media.closest("a") ? "a" : "span");
    if (link instanceof HTMLAnchorElement && url) link.href = url.href;
    link.textContent = label;
    media.replaceWith(link);
  }

  // DOMPurify drops the contents of forbidden media elements, including converted source links.
  for (const media of document.querySelectorAll("video, audio")) media.replaceWith(...media.childNodes);

  // A separate instance keeps these hooks away from other callers.
  const purifier = createPurifier(window);
  purifier.addHook("uponSanitizeAttribute", (node, data) => {
    if (data.attrName === "src") {
      data.keepAttr = node.localName === "img" && webUrl(data.attrValue)?.origin === CLE_ORIGIN;
    } else if (data.attrName === "style") {
      // Rebuild from properties that cannot reference a resource.
      const { style } = node as HTMLElement;
      data.attrValue = textStyles.flatMap(name => {
        const value = style.getPropertyValue(name);
        return value && !/url|var|image|\\/i.test(value) ? [`${name}: ${value}`] : [];
      }).join("; ");
    }
  });
  purifier.addHook("afterSanitizeAttributes", node => {
    if (node.localName !== "a" || !node.hasAttribute("href")) return;
    const href = node.getAttribute("href")?.trim();
    if (href && !href.startsWith("#")) {
      const url = webUrl(href);
      if (url) node.setAttribute("href", url.href);
    }
    node.setAttribute("target", "_blank");
    node.setAttribute("rel", "noopener noreferrer");
  });
  return purifier.sanitize(document.body.innerHTML, {
    USE_PROFILES: { html: true },
    FORBID_TAGS: ["style", "video", "audio", "source", "track"],
    FORBID_ATTR: ["srcset", "background", "poster"],
  });
}
