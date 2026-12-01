import { fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";

import type { AlertSummary } from "../api/types";
import { QueueList } from "./AlertQueue";

function alert(id: string, severity: string, priority: number): AlertSummary {
  return {
    id,
    reference: `ALR-${id}`,
    customer_ref: "CUST-0001",
    severity,
    priority_score: priority,
    status: "new",
    assignee_id: null,
    assignee_name: null,
    transaction_count: 1,
    resolution_reason: null,
    opened_at: "2026-01-01T00:00:00Z",
    last_activity_at: "2026-01-01T00:00:00Z",
    closed_at: null,
    version: 1,
  };
}
const ITEMS = [alert("a", "critical", 97), alert("b", "high", 81), alert("c", "medium", 64)];

function Harness({ onSelect }: { onSelect?: (id: string) => void }) {
  const [selected, setSelected] = useState("a");
  return (
    <>
      <input aria-label="Search" />
      <QueueList
        items={ITEMS}
        selectedId={selected}
        onSelect={(id) => {
          setSelected(id);
          onSelect?.(id);
        }}
      />
    </>
  );
}

const selected = () => screen.getAllByRole("option").find((o) => o.getAttribute("aria-selected") === "true");

describe("QueueList", () => {
  beforeAll(() => {
    Element.prototype.scrollIntoView = () => {};
  });

  it("shows priority, reference and severity for each alert", () => {
    render(<Harness />);
    expect(screen.getAllByRole("option")).toHaveLength(3);
    expect(screen.getByLabelText("Priority 97")).toBeInTheDocument();
    expect(screen.getByText("ALR-b")).toBeInTheDocument();
    expect(screen.getByText("Critical")).toBeInTheDocument();
  });

  it("moves down with j and up with k, stopping at the ends", () => {
    render(<Harness />);
    fireEvent.keyDown(window, { key: "j" });
    expect(selected()).toHaveTextContent("ALR-b");
    fireEvent.keyDown(window, { key: "j" });
    fireEvent.keyDown(window, { key: "j" });
    expect(selected()).toHaveTextContent("ALR-c");
    fireEvent.keyDown(window, { key: "k" });
    fireEvent.keyDown(window, { key: "k" });
    fireEvent.keyDown(window, { key: "k" });
    expect(selected()).toHaveTextContent("ALR-a");
  });

  it("ignores j and k while the user is typing", () => {
    const onSelect = vi.fn();
    render(<Harness onSelect={onSelect} />);
    fireEvent.keyDown(screen.getByLabelText("Search"), { key: "j" });
    expect(onSelect).not.toHaveBeenCalled();
    expect(selected()).toHaveTextContent("ALR-a");
  });

  it("explains an empty queue", () => {
    render(<QueueList items={[]} onSelect={() => {}} />);
    expect(screen.getByText(/queue is clear/)).toBeInTheDocument();
  });
});
