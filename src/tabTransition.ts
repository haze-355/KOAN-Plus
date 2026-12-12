import transitionCss from "./transition.css?inline";

// The temporary about:blank document has no app styles or React root.
export function showTabTransition(tab: Window, title: string, message: string, hint?: string) {
  const doc = tab.document;
  doc.title = title;
  doc.documentElement.lang = document.documentElement.lang;
  doc.documentElement.dataset.theme = document.documentElement.dataset.theme ?? "light";
  const style = doc.createElement("style");
  style.textContent = transitionCss;
  doc.head.append(style);

  const main = doc.createElement("main");
  main.className = "startup";
  main.setAttribute("role", "status");
  const brand = doc.createElement("strong");
  const plus = doc.createElement("b");
  plus.textContent = "Plus";
  brand.append("KOAN ", plus);
  const status = doc.createElement("span");
  status.textContent = message;
  main.append(brand, status);
  if (hint) {
    const detail = doc.createElement("small");
    detail.textContent = hint;
    main.append(detail);
  }
  doc.body.replaceChildren(main);
}
