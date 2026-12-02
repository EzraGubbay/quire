// Deterministic force layout for graph indexes. It runs on the server, over the full (ungated) data, so nodes keep
// their place as lectures unlock. Next-free and DOM-free: the only import is d3-force, whose default random source
// and initial positions are already fixed. Coordinates are the box's top-left corner, as stored in the data.
import {
  forceCollide,
  forceLink,
  forceManyBody,
  forceSimulation,
  forceX,
  forceY,
  type SimulationLinkDatum,
  type SimulationNodeDatum,
} from 'd3-force';

/** Node box used to convert between the stored top-left corner and the simulation's centre. */
const BOX_W = 140;
const BOX_H = 40;
const TICKS = 300;

export interface LayoutNode {
  id: string;
  x?: number;
  y?: number;
}
export interface LayoutEdge {
  from: string;
  to: string;
}
interface SimNode extends SimulationNodeDatum {
  id: string;
}

/** A fixed-seed linear congruential generator (the constants d3-force itself uses), so ties break the same way. */
function seededRandom(): () => number {
  let s = 1;
  return () => {
    s = (1664525 * s + 1013904223) % 4294967296;
    return s / 4294967296;
  };
}

/**
 * Positions for every node, top-left, rounded to integers. A node with a stored `x`/`y` is pinned there. Edges that
 * name an unknown node are ignored. The same input always gives the same output.
 */
export function layoutGraph(nodes: LayoutNode[], edges: LayoutEdge[]): Map<string, { x: number; y: number }> {
  const sim: SimNode[] = nodes.map((n) =>
    n.x !== undefined && n.y !== undefined
      ? { id: n.id, x: n.x + BOX_W / 2, y: n.y + BOX_H / 2, fx: n.x + BOX_W / 2, fy: n.y + BOX_H / 2 }
      : { id: n.id },
  );
  const known = new Set(nodes.map((n) => n.id));
  const links: SimulationLinkDatum<SimNode>[] = edges
    .filter((e) => known.has(e.from) && known.has(e.to))
    .map((e) => ({ source: e.from, target: e.to }));
  const simulation = forceSimulation(sim)
    .randomSource(seededRandom())
    .force(
      'link',
      forceLink<SimNode, SimulationLinkDatum<SimNode>>(links)
        .id((d) => d.id)
        .distance(170),
    )
    .force('charge', forceManyBody().strength(-420))
    .force('collide', forceCollide(90))
    .force('x', forceX(0).strength(0.05))
    .force('y', forceY(0).strength(0.05))
    .stop();
  simulation.tick(TICKS);
  const out = new Map<string, { x: number; y: number }>();
  for (const n of sim)
    out.set(n.id, {
      x: Math.round((n.x ?? 0) - BOX_W / 2),
      y: Math.round((n.y ?? 0) - BOX_H / 2),
    });
  return out;
}
