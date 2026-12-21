import { StrictMode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { useOutputJson } from "./use-output-json";

const fetchMock = vi.fn();
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  fetchMock.mockReset();
});

function Probe({ url }: { url: string }) {
  const { data, problem } = useOutputJson<{ n: number }>(url);
  return <p>{problem ? problem.message : data ? `n=${data.n}` : "loading"}</p>;
}

describe("useOutputJson", () => {
  it("asks once for a url even when the effect runs twice (Strict Mode)", async () => {
    fetchMock.mockImplementation(async () => Response.json({ n: 1 }));
    vi.stubGlobal("fetch", fetchMock);
    render(
      <StrictMode>
        <Probe url="/api/jobs/j1/output" />
      </StrictMode>
    );
    await screen.findByText("n=1");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("asks again for a url after its answer, and shows a refusal in the output's words", async () => {
    fetchMock.mockImplementationOnce(async () =>
      Response.json({ detail: { code: "anvil_unreachable", message: "x" } }, { status: 503 })
    );
    vi.stubGlobal("fetch", fetchMock);
    const { rerender } = render(<Probe url="/api/jobs/j2/output" />);
    await screen.findByText(/Anvil could not be reached/);
    fetchMock.mockImplementationOnce(async () => Response.json({ n: 2 }));
    rerender(<Probe url="/api/jobs/j2/output?x=1" />);
    await waitFor(() => expect(screen.getByText("n=2")).toBeTruthy());
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
