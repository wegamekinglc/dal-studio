import { act, fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { api, type ProductTemplate } from "../../src/api/client";
import ProductBuilder from "../../src/pages/ProductBuilder";

const template: ProductTemplate = {
  key: "european_call",
  name: "European Call",
  description: "Original",
  rows: [
    { date_kind: "label", label: "STRIKE", event: "120.00" },
    { date_kind: "date", date: "2025-09-15", event: "call pays MAX(spot() - STRIKE, 0.0)" },
  ],
};

it("keeps edits and discards late debug output when the schedule changes", async () => {
  vi.spyOn(api, "listProducts").mockResolvedValue([]);
  vi.spyOn(api, "listTemplates").mockResolvedValue([template]);
  const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
  let resolve!: (value: { debug: string }) => void;
  const debug = vi
    .spyOn(api, "debugProduct")
    .mockReturnValueOnce(
      new Promise((done) => {
        resolve = done;
      }),
    )
    .mockResolvedValue({ debug: "new output" });
  render(<ProductBuilder />);
  fireEvent.click(await screen.findByText("European Call"));
  fireEvent.click(screen.getByRole("button", { name: "Debug (DAL)" }));
  expect(debug).toHaveBeenCalledWith(template.rows, "2022-09-15");
  const input = screen.getByLabelText("Row 1 script") as HTMLTextAreaElement;
  fireEvent.change(input, { target: { value: "125" } });
  await act(async () => resolve({ debug: "old output" }));
  expect(screen.queryByText("old output")).toBeNull();
  expect(screen.getByRole("status").textContent).toContain("Inputs changed");
  fireEvent.click(screen.getByText("New blank"));
  expect(confirm).toHaveBeenCalledOnce();
  expect(input.value).toBe("125");
  fireEvent.click(screen.getByRole("button", { name: "Debug (DAL)" }));
  await screen.findByText("new output");
  fireEvent.change(screen.getByLabelText("Debug as of"), { target: { value: "2022-09-16" } });
  expect(screen.queryByText("new output")).toBeNull();
});

it("keeps the editor usable after a template error and focuses the missing input", async () => {
  vi.spyOn(api, "listProducts").mockResolvedValue([{ ...template, id: "a", name: "Saved" }]);
  vi.spyOn(api, "listTemplates").mockRejectedValue(new Error("Failed to load templates"));
  const save = vi.spyOn(api, "createProduct");
  render(<ProductBuilder />);
  await screen.findByText("Saved");
  fireEvent.click(screen.getByRole("button", { name: "Save product" }));
  expect(document.activeElement).toBe(screen.getByLabelText("Row 1 label"));
  expect(save).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText("Load"));
  expect((screen.getByLabelText("Row 2 date") as HTMLInputElement).value).toBe("2025-09-15");
});
