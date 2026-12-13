import { describe, expect, it } from "vitest";
import { withoutInlineHandlers } from "./parser-html";

describe("detached HTML parsing under extension CSP", () => {
  it("keeps only KOAN anchor click data and prevents private attribute collisions", () => {
    const input = `<body onload="start()"><a data-kp-click="fake()" OnClick = "addSchedule(20261005)" onfocus='focus()'>5</a><input onchange=refresh()></body>`;
    expect(withoutInlineHandlers(input, { keepKoanClicks: true })).toBe(`<body ><a  data-kp-click = "addSchedule(20261005)" >5</a><input ></body>`);
    expect(withoutInlineHandlers(input)).toBe(`<body ><a   >5</a><input ></body>`);
  });

  it("preserves text, quoted values, file metadata and encoded syllabus arguments", () => {
    const content = `<!-- <a onclick="comment"> --><script>let sample = '<a onclick="demo">'</script><textarea><b onclick="sample"></textarea> onclick=literal`;
    const metadata = `data-bbfile='{"linkName":"A > B onclick=example"}' href="/sample"`;
    const call = "syllabusRefer(&#39;2026&#39;,&#39;01&#39;,&#39;123456&#39;)";
    expect(withoutInlineHandlers(`${content}<a ${metadata}\nONCLICK="${call}">text</a>`, { keepKoanClicks: true }))
      .toBe(`${content}<a ${metadata}\ndata-kp-click="${call}">text</a>`);
  });

  it("skips clean tags but still scans past repeated raw text and removes slash handlers", () => {
    const raw = ["script", "STYLE", "title", "textarea", "script"].map(name =>
      `<${name} class="safe"><i onclick="literal"></${name} >`).join("");
    expect(withoutInlineHandlers('<a href="#"onclick="x">')).toBe('<a href="#">');
    const prefix = `<div><img alt="only > text">${raw}</div>`;
    const html = prefix + '<b/OnLoad=x><a DATA-KP-CLICK="fake" onclick="ok">';
    for (let i = 0; i < 2; i++) {
      expect(withoutInlineHandlers(html, { keepKoanClicks: true })).toBe(prefix + '<b/><a  data-kp-click="ok">');
    }
  });

  it("leaves ordinary content unchanged", () => {
    const html = '<form id="ScheduleListForm"><input name="page" value="2"></form>';
    expect(withoutInlineHandlers(html, { keepKoanClicks: true })).toBe(html);
  });
});
