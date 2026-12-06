import { describe, expect, test } from "bun:test";
import { drawnName, drawnType, type Ink, type Point, paintStroke, pieceAt, pointIn, scaleOf, tailOf } from "./draw.ts";

/** an Ink that writes down what it was asked to draw */
function recorder() {
  const calls: string[] = [];
  const say =
    (name: string) =>
    (...args: unknown[]) => {
      const numbers = args.filter((n): n is number => typeof n === "number");
      calls.push(`${name}(${numbers.map((n) => Math.round(n * 100) / 100).join(",")})`);
    };
  const ink: Ink = {
    lineWidth: 0,
    lineCap: "butt",
    lineJoin: "miter",
    strokeStyle: "",
    fillStyle: "",
    beginPath: say("begin"),
    moveTo: say("move"),
    lineTo: say("line"),
    quadraticCurveTo: say("curve"),
    arc: say("arc"),
    stroke: say("stroke"),
    fill: say("fill"),
  };
  return { ink, calls };
}

describe("a press in the window, as a point of the picture", () => {
  const picture = { width: 1200, height: 600 };
  const box = { left: 100, top: 50, width: 400, height: 200 };

  test("a picture shown at a third of its size is three pixels to the CSS pixel", () => {
    expect(scaleOf(picture, box)).toBe(3);
    expect(pointIn(100, 50, box, picture)).toEqual([0, 0]);
    expect(pointIn(300, 150, box, picture)).toEqual([600, 300]);
    expect(pointIn(500, 250, box, picture)).toEqual([1200, 600]);
  });

  test("a pen carried past the edge goes on outside the picture, where the canvas cuts it", () => {
    expect(pointIn(90, 40, box, picture)).toEqual([-30, -30]);
  });

  test("a box with no size yet is read at the picture's own scale", () => {
    const empty = { left: 0, top: 0, width: 0, height: 0 };
    expect(scaleOf(picture, empty)).toBe(1);
    expect(pointIn(7, 9, empty, picture)).toEqual([7, 9]);
  });
});

describe("the line a run of points makes", () => {
  const points: Point[] = [
    [0, 0],
    [10, 0],
    [10, 10],
  ];

  test("the first point is a dot, the second a line halfway to it, the third rounds the corner", () => {
    expect(pieceAt(points, 0)).toEqual({ kind: "dot", at: [0, 0] });
    expect(pieceAt(points, 1)).toEqual({ kind: "line", from: [0, 0], to: [5, 0] });
    expect(pieceAt(points, 2)).toEqual({ kind: "curve", from: [5, 0], by: [10, 0], to: [10, 5] });
    expect(pieceAt(points, 3)).toBeNull();
  });

  test("the tail runs from where the last piece stopped to where the pen was lifted", () => {
    expect(tailOf(points)).toEqual({ kind: "line", from: [10, 5], to: [10, 10] });
    expect(tailOf([[4, 4]])).toBeNull();
  });

  test("a piece depends only on the points before it, so a redraw matches the live line", () => {
    const longer: Point[] = [...points, [20, 10]];
    for (let i = 0; i < points.length; i++) expect(pieceAt(longer, i)).toEqual(pieceAt(points, i));
  });

  test("a stroke of one point is a dot the pen's width", () => {
    const { ink, calls } = recorder();
    paintStroke(ink, { width: 12, points: [[30, 40]] }, "red");
    expect(calls).toEqual(["begin()", "arc(30,40,6,0,6.28)", "fill()"]);
    expect(ink.fillStyle).toBe("red");
  });

  test("a stroke is drawn end to end, in its own width and with round ends", () => {
    const { ink, calls } = recorder();
    paintStroke(ink, { width: 8, points }, "red");
    expect(calls.filter((c) => !/^(begin|stroke|fill)/.test(c))).toEqual([
      "arc(0,0,4,0,6.28)",
      "move(0,0)",
      "line(5,0)",
      "move(5,0)",
      "curve(10,0,10,5)",
      "move(10,5)",
      "line(10,10)",
    ]);
    expect(ink.lineWidth).toBe(8);
    expect(ink.lineCap).toBe("round");
    expect(ink.strokeStyle).toBe("red");
  });
});

describe("the file a drawn picture becomes", () => {
  test("a photo stays a JPEG and everything else is a PNG", () => {
    expect(drawnType("image/jpeg")).toBe("image/jpeg");
    expect(drawnType("image/png")).toBe("image/png");
    expect(drawnType("image/webp")).toBe("image/png");
    expect(drawnType("")).toBe("image/png");
  });

  test("the name keeps its ending when the format is the same", () => {
    expect(drawnName("preview.png", "image/png")).toBe("preview.png");
    expect(drawnName("Holiday.JPEG", "image/jpeg")).toBe("Holiday.JPEG");
  });

  test("a picture saved in another format is named for the one it is in now", () => {
    expect(drawnName("shot.webp", "image/png")).toBe("shot.png");
    expect(drawnName("pasted", "image/png")).toBe("pasted.png");
    expect(drawnName("scan.png", "image/jpeg")).toBe("scan.jpg");
  });
});
