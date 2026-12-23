import { expect, it } from "vitest";
import { renderToString } from "react-dom/server";
import { BarChart } from "@/components/charts/bar-chart";

it("writes each bar's count and day into the server's HTML", () => {
  const html = renderToString(<BarChart points={[{ bucket: "2026-12-07T12:00:00Z", count: 4 }]} />);
  expect(html).toMatch(/<title>4 on [^<]+<\/title>/);
});
