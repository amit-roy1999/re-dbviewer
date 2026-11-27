import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn().mockResolvedValue(undefined),
}));

import { ResultGrid } from "@/components/ResultGrid";
import { sampleResult } from "@/lib/__tests__/fixtures";

describe("ResultGrid", () => {
  it("renders columns and rows", () => {
    render(<ResultGrid result={sampleResult} />);
    const grid = screen.getByTestId("result-grid");
    expect(grid).toBeInTheDocument();
    expect(grid).toHaveTextContent("id");
    expect(grid).toHaveTextContent("name");
    expect(grid).toHaveTextContent("Ada");
    expect(grid).toHaveTextContent("Alan");
  });
});

describe("ResultGrid empty / DML states", () => {
  afterEach(cleanup);

  it("shows the empty state for an empty SELECT", () => {
    render(<ResultGrid result={{ columns: ["id"], rows: [], rowsAffected: null }} />);
    expect(screen.getByTestId("result-empty")).toHaveTextContent("No rows");
    expect(screen.getByTestId("result-empty")).toHaveTextContent("Adjust filters");
  });

  it("shows rows affected for DML, without the filter hint", () => {
    render(<ResultGrid result={{ columns: [], rows: [], rowsAffected: 3 }} />);
    expect(screen.getByTestId("result-empty")).toHaveTextContent("3 rows affected");
    expect(screen.queryByText(/Adjust filters/)).not.toBeInTheDocument();
    cleanup();
    render(<ResultGrid result={{ columns: [], rows: [], rowsAffected: 1 }} />);
    expect(screen.getByTestId("result-empty")).toHaveTextContent("1 row affected");
  });

  it("summary shows the row count", () => {
    render(<ResultGrid result={sampleResult} />);
    expect(screen.getByTestId("result-summary")).toHaveTextContent("2 rows");
  });
});
