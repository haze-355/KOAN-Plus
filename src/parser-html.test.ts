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

  it("leaves ordinary content unchanged", () => {
    const html = '<form id="ScheduleListForm"><input name="page" value="2"></form>';
    expect(withoutInlineHandlers(html, { keepKoanClicks: true })).toBe(html);
  });
});
