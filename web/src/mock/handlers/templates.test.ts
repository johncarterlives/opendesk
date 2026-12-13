import { beforeAll, expect, it } from "vitest";
import { dispatch } from "../router";
import { seed } from "../seed";
import { registerTemplates } from "./templates";

beforeAll(() => {
  seed();
  registerTemplates();
});

it.each([
  ["reply", "<p>Person</p>", "<p>Automatic</p>"],
  ["auto_reply", "<p>Automatic</p>", "<p>Person</p>"],
  ["csat", "<p>Automatic</p>", "<p>Person</p>"],
])("previews the author type for %s", async (kind, expected, other) => {
  const response = await dispatch("/v1/templates/preview", {
    method: "POST",
    body: JSON.stringify({
      kind,
      body_html: `{% if agent.type == "human" %}<p>Person</p>{% else %}<p>Automatic</p>{% endif %}`,
    }),
  });
  expect(response.ok).toBe(true);
  const { html } = await response.json();
  expect(html).toContain(expected);
  expect(html).not.toContain(other);
});
