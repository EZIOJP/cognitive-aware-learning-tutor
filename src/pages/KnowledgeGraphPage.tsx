import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router";
import {
  BookOpen,
  CornerDownLeft,
  FileText,
  GitBranch,
  Loader2,
  Maximize2,
  RefreshCw,
  Search,
  Sparkles,
  Table2,
  X,
} from "lucide-react";
import {
  learnHarnessApi,
  type ConstellationEdge,
  type ConstellationNode,
  type ConstellationResponse,
} from "@/api/learnHarnessClient";

interface SimNode extends ConstellationNode {
  x: number;
  y: number;
  vx: number;
  vy: number;
  radius: number;
  pinned?: boolean;
}

const CLUSTER_PALETTE: Record<string, { glow: string; accent: string; label: string }> = {
  data_foundations: { glow: "rgba(34, 211, 238, 0.16)", accent: "#22d3ee", label: "Data Foundations" },
  math: { glow: "rgba(168, 85, 247, 0.18)", accent: "#a855f7", label: "Math" },
  studio: { glow: "rgba(52, 211, 153, 0.15)", accent: "#34d399", label: "Studio" },
  phone_imports: { glow: "rgba(251, 191, 36, 0.14)", accent: "#fbbf24", label: "Phone Imports" },
  general: { glow: "rgba(244, 114, 182, 0.14)", accent: "#f472b6", label: "General" },
};

function clusterStyle(cluster: string) {
  return (
    CLUSTER_PALETTE[cluster] ?? {
      glow: "rgba(129, 140, 248, 0.15)",
      accent: "#818cf8",
      label: cluster.replace(/_/g, " "),
    }
  );
}

function hashAngle(str: string): number {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return ((h >>> 0) % 360) * (Math.PI / 180);
}

export function KnowledgeGraphPage() {
  const navigate = useNavigate();
  const [data, setData] = useState<ConstellationResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [viewMode, setViewMode] = useState<"graph" | "table">("graph");
  const [search, setSearch] = useState("");
  const [clusterFilter, setClusterFilter] = useState<string>("all");
  const [showHeadings, setShowHeadings] = useState(true);
  const [gapsOnly, setGapsOnly] = useState(false);
  const [selectedNode, setSelectedNode] = useState<ConstellationNode | null>(null);

  const [learnPrompt, setLearnPrompt] = useState("");
  const [learnMode, setLearnMode] = useState<"teach" | "practice">("teach");

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);

  // Mutable simulation & camera refs (kept outside React state for 60fps rendering)
  const simNodesRef = useRef<SimNode[]>([]);
  const simEdgesRef = useRef<Array<{ a: SimNode; b: SimNode; kind: ConstellationEdge["kind"] }>>([]);
  const cameraRef = useRef({ x: 0, y: 0, zoom: 1 });
  const hoveredIdRef = useRef<string | null>(null);
  const selectedIdRef = useRef<string | null>(null);
  const draggingNodeRef = useRef<SimNode | null>(null);
  const panningRef = useRef<{ active: boolean; startX: number; startY: number; camX: number; camY: number }>({
    active: false,
    startX: 0,
    startY: 0,
    camX: 0,
    camY: 0,
  });
  const searchRef = useRef("");

  useEffect(() => {
    searchRef.current = search.trim().toLowerCase();
  }, [search]);

  useEffect(() => {
    selectedIdRef.current = selectedNode?.id ?? null;
  }, [selectedNode]);

  const loadGraph = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await learnHarnessApi.graphConstellation();
      setData(res);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load Knowledge Graph (is :8000 running?)");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadGraph();
  }, [loadGraph]);

  const handleSyncNotes = async () => {
    setSyncing(true);
    try {
      await learnHarnessApi.indexAllToGraph();
      await loadGraph();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to sync notes");
    } finally {
      setSyncing(false);
    }
  };

  // Filter nodes & edges by cluster and headings toggle
  const filtered = useMemo(() => {
    if (!data) return { nodes: [] as ConstellationNode[], edges: [] as ConstellationEdge[] };
    const nodes = data.nodes.filter((n) => {
      if (!showHeadings && n.kind === "topic") return false;
      if (gapsOnly && n.kind === "note" && n.status !== "gap") return false;
      if (clusterFilter !== "all" && n.kind !== "concept" && n.cluster !== clusterFilter) return false;
      return true;
    });
    const nodeIds = new Set(nodes.map((n) => n.id));
    const edges = data.edges.filter((e) => nodeIds.has(e.source) && nodeIds.has(e.target));
    // If cluster filter is active, drop disconnected concept hubs
    if (clusterFilter !== "all") {
      const connected = new Set<string>();
      edges.forEach((e) => {
        connected.add(e.source);
        connected.add(e.target);
      });
      return {
        nodes: nodes.filter((n) => n.kind !== "concept" || connected.has(n.id)),
        edges,
      };
    }
    return { nodes, edges };
  }, [data, clusterFilter, showHeadings, gapsOnly]);

  const fitCamera = useCallback(() => {
    const nodes = simNodesRef.current;
    const canvas = canvasRef.current;
    if (!nodes.length || !canvas) {
      cameraRef.current = { x: 0, y: 0, zoom: 1 };
      return;
    }
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (const n of nodes) {
      if (n.x < minX) minX = n.x;
      if (n.x > maxX) maxX = n.x;
      if (n.y < minY) minY = n.y;
      if (n.y > maxY) maxY = n.y;
    }
    const w = canvas.clientWidth || 900;
    const h = canvas.clientHeight || 600;
    const spanX = Math.max(240, maxX - minX + 160);
    const spanY = Math.max(240, maxY - minY + 180);
    const zoom = Math.min(1.35, Math.max(0.32, Math.min(w / spanX, h / spanY)));
    cameraRef.current = {
      x: (minX + maxX) / 2,
      y: (minY + maxY) / 2,
      zoom,
    };
  }, []);

  // Initialize & warm up force-directed layout when filtered data changes
  useEffect(() => {
    if (viewMode !== "graph" || filtered.nodes.length === 0) return;
    const clusters = Array.from(new Set(filtered.nodes.map((n) => n.cluster)));
    const clusterCenters = new Map<string, { x: number; y: number }>();
    clusters.forEach((c, idx) => {
      const ang = (idx / Math.max(1, clusters.length)) * Math.PI * 2 - Math.PI / 2;
      const dist = clusters.length > 1 ? 260 : 0;
      clusterCenters.set(c, { x: Math.cos(ang) * dist, y: Math.sin(ang) * dist });
    });

    const simNodes: SimNode[] = filtered.nodes.map((n, idx) => {
      const center = n.kind === "concept" ? { x: 0, y: 0 } : (clusterCenters.get(n.cluster) ?? { x: 0, y: 0 });
      const ang = hashAngle(n.id) + (idx * 0.6180339) % (Math.PI * 2);
      const spread = (n.kind === "concept" ? 80 : n.kind === "note" ? 130 : 200) + (idx % 5) * 14;
      const radius =
        n.kind === "concept"
          ? Math.min(20, 6 + Math.sqrt(Math.max(1, n.degree)) * 3.4)
          : n.kind === "note"
            ? 5.5
            : 3.0;
      return {
        ...n,
        x: center.x + Math.cos(ang) * spread,
        y: center.y + Math.sin(ang) * spread,
        vx: 0,
        vy: 0,
        radius,
      };
    });

    const byId = new Map(simNodes.map((n) => [n.id, n]));
    const simEdges = filtered.edges
      .map((e) => {
        const a = byId.get(e.source);
        const b = byId.get(e.target);
        return a && b ? { a, b, kind: e.kind } : null;
      })
      .filter((x): x is { a: SimNode; b: SimNode; kind: ConstellationEdge["kind"] } => x !== null);

    // Warm up physics synchronously so the constellation opens already nicely laid out
    const stepPhysics = (alpha: number) => {
      const nLen = simNodes.length;
      for (let i = 0; i < nLen; i++) {
        const a = simNodes[i];
        const target = a.kind === "concept" ? { x: 0, y: 0 } : (clusterCenters.get(a.cluster) ?? { x: 0, y: 0 });
        a.vx += (target.x - a.x) * 0.01 * alpha;
        a.vy += (target.y - a.y) * 0.01 * alpha;

        for (let j = i + 1; j < nLen; j++) {
          const b = simNodes[j];
          const dx = b.x - a.x || 0.5;
          const dy = b.y - a.y || 0.5;
          const distSq = Math.max(36, dx * dx + dy * dy);
          if (distSq > 90000) continue;
          const dist = Math.sqrt(distSq);
          const repulse = Math.min(24, ((a.kind === "concept" || b.kind === "concept" ? 1800 : 1000) / distSq) * alpha);
          const fx = (dx / dist) * repulse;
          const fy = (dy / dist) * repulse;
          a.vx -= fx;
          a.vy -= fy;
          b.vx += fx;
          b.vy += fy;
        }
      }
      for (const e of simEdges) {
        const dx = e.b.x - e.a.x;
        const dy = e.b.y - e.a.y;
        const dist = Math.sqrt(dx * dx + dy * dy) || 1;
        const ideal = e.kind === "concept" ? 110 : e.kind === "heading" ? 72 : 52;
        const strength = e.kind === "concept" ? 0.03 : 0.04;
        const force = Math.max(-18, Math.min(18, (dist - ideal) * strength * alpha));
        const fx = (dx / dist) * force;
        const fy = (dy / dist) * force;
        e.a.vx += fx;
        e.a.vy += fy;
        e.b.vx -= fx;
        e.b.vy -= fy;
      }
      for (const n of simNodes) {
        if (n.pinned) {
          n.vx = 0;
          n.vy = 0;
          continue;
        }
        n.vx = Math.max(-20, Math.min(20, n.vx * 0.82));
        n.vy = Math.max(-20, Math.min(20, n.vy * 0.82));
        n.x += n.vx;
        n.y += n.vy;
      }
    };

    for (let t = 0; t < 110; t++) {
      stepPhysics(Math.max(0.15, 1 - t / 130));
    }

    simNodesRef.current = simNodes;
    simEdgesRef.current = simEdges;
    let fittedOnce = false;

    // Live animation loop
    let rafId = 0;
    let liveAlpha = 0.2;

    const render = () => {
      const canvas = canvasRef.current;
      const container = containerRef.current;
      if (!canvas || !container) {
        rafId = requestAnimationFrame(render);
        return;
      }

      const dpr = window.devicePixelRatio || 1;
      const w = container.clientWidth || window.innerWidth;
      const h = container.clientHeight || Math.max(520, window.innerHeight - 120);
      if (canvas.width !== Math.floor(w * dpr) || canvas.height !== Math.floor(h * dpr)) {
        canvas.width = Math.floor(w * dpr);
        canvas.height = Math.floor(h * dpr);
        canvas.style.width = `${w}px`;
        canvas.style.height = `${h}px`;
      }
      if (!fittedOnce && w > 0 && h > 0) {
        fittedOnce = true;
        fitCamera();
      }

      if (draggingNodeRef.current || liveAlpha > 0.015) {
        stepPhysics(draggingNodeRef.current ? 0.25 : liveAlpha);
        liveAlpha *= 0.985;
      }

      const ctx = canvas.getContext("2d");
      if (!ctx) return;

      ctx.save();
      ctx.scale(dpr, dpr);
      ctx.fillStyle = "#09090d";
      ctx.fillRect(0, 0, w, h);

      const cam = cameraRef.current;
      ctx.translate(w / 2, h / 2);
      ctx.scale(cam.zoom, cam.zoom);
      ctx.translate(-cam.x, -cam.y);

      // 1. Soft radial nebula glow per cluster (LearnHarness constellation aesthetic)
      const clusterSums = new Map<string, { sx: number; sy: number; count: number }>();
      for (const n of simNodes) {
        if (n.kind === "concept") continue;
        const cur = clusterSums.get(n.cluster) ?? { sx: 0, sy: 0, count: 0 };
        cur.sx += n.x;
        cur.sy += n.y;
        cur.count += 1;
        clusterSums.set(n.cluster, cur);
      }
      for (const [cl, s] of clusterSums.entries()) {
        if (s.count === 0) continue;
        const cx = s.sx / s.count;
        const cy = s.sy / s.count;
        const r = Math.max(190, Math.min(340, 140 + s.count * 8));
        const grad = ctx.createRadialGradient(cx, cy, 10, cx, cy, r);
        grad.addColorStop(0, clusterStyle(cl).glow);
        grad.addColorStop(1, "rgba(9, 9, 13, 0)");
        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.arc(cx, cy, r, 0, Math.PI * 2);
        ctx.fill();
      }

      // Build active highlight set from hover / selection / search
      const activeId = hoveredIdRef.current || selectedIdRef.current;
      const q = searchRef.current;
      const neighbors = new Set<string>();
      if (activeId) {
        neighbors.add(activeId);
        for (const e of simEdges) {
          if (e.a.id === activeId) neighbors.add(e.b.id);
          else if (e.b.id === activeId) neighbors.add(e.a.id);
        }
      }
      const searchMatches = new Set<string>();
      if (q) {
        for (const n of simNodes) {
          if (n.full_label.toLowerCase().includes(q) || n.cluster.toLowerCase().includes(q)) {
            searchMatches.add(n.id);
          }
        }
      }

      const isDimmed = (id: string) => {
        if (q && searchMatches.size > 0 && !searchMatches.has(id)) return true;
        if (activeId && !neighbors.has(id)) return true;
        return false;
      };

      // 2. Edges
      for (const e of simEdges) {
        const edgeHot = activeId && (e.a.id === activeId || e.b.id === activeId);
        const dim = isDimmed(e.a.id) && isDimmed(e.b.id);
        ctx.save();
        ctx.beginPath();
        if (e.kind === "similar") {
          ctx.setLineDash([4 / cam.zoom, 4 / cam.zoom]);
        }
        ctx.moveTo(e.a.x, e.a.y);
        ctx.lineTo(e.b.x, e.b.y);
        if (edgeHot) {
          ctx.strokeStyle = e.kind === "similar" ? "rgba(34, 211, 238, 0.85)" : "rgba(255, 255, 255, 0.55)";
          ctx.lineWidth = 1.5 / cam.zoom;
        } else if (dim) {
          ctx.strokeStyle = "rgba(255, 255, 255, 0.04)";
          ctx.lineWidth = 0.7 / cam.zoom;
        } else if (e.kind === "similar") {
          ctx.strokeStyle = "rgba(34, 211, 238, 0.34)";
          ctx.lineWidth = 1.1 / cam.zoom;
        } else {
          ctx.strokeStyle =
            e.kind === "concept" ? "rgba(186, 200, 224, 0.24)" : "rgba(186, 200, 224, 0.14)";
          ctx.lineWidth = (e.kind === "concept" ? 1.0 : 0.75) / cam.zoom;
        }
        ctx.stroke();
        ctx.restore();
      }

      // 3. Nodes & Labels
      for (const n of simNodes) {
        const dim = isDimmed(n.id);
        const isHot = n.id === activeId || searchMatches.has(n.id);
        const style = clusterStyle(n.cluster);

        ctx.save();
        ctx.globalAlpha = dim ? 0.18 : 1;

        ctx.beginPath();
        ctx.arc(n.x, n.y, n.radius, 0, Math.PI * 2);

        if (n.kind === "concept") {
          ctx.fillStyle = isHot ? "rgba(226, 232, 240, 0.55)" : "rgba(148, 163, 184, 0.34)";
          ctx.fill();
          ctx.lineWidth = (isHot ? 1.8 : 1.0) / cam.zoom;
          ctx.strokeStyle = isHot ? "#ffffff" : "rgba(203, 213, 225, 0.45)";
          ctx.stroke();
        } else if (n.kind === "note") {
          ctx.fillStyle = n.source === "PDF" ? "#fbbf24" : "#f43f5e";
          ctx.fill();
          if (n.status === "mastered" || n.status === "gap" || isHot) {
            ctx.beginPath();
            ctx.arc(n.x, n.y, n.radius + 3 / cam.zoom, 0, Math.PI * 2);
            ctx.lineWidth = 1.8 / cam.zoom;
            ctx.strokeStyle = isHot
              ? "#ffffff"
              : n.status === "mastered"
                ? "#34d399"
                : "#fbbf24";
            ctx.stroke();
          }
        } else {
          ctx.fillStyle = isHot ? "#ffffff" : style.accent;
          ctx.fill();
        }

        // Labels: always show for concepts & notes; show for headings when zoomed in or highlighted
        const showLabel =
          n.kind === "concept" ||
          n.kind === "note" ||
          isHot ||
          (activeId && neighbors.has(n.id)) ||
          cam.zoom > 0.95;

        if (showLabel) {
          const fontSize =
            n.kind === "concept"
              ? Math.max(10, Math.min(13, 10 + n.degree * 0.3)) / cam.zoom
              : n.kind === "note"
                ? 10.5 / cam.zoom
                : 9 / cam.zoom;
          ctx.font = `${n.kind === "note" || isHot ? "600 " : "500 "}${fontSize}px ui-sans-serif, system-ui, sans-serif`;
          ctx.textAlign = "center";
          ctx.textBaseline = "top";
          ctx.fillStyle = isHot
            ? "#ffffff"
            : n.kind === "concept"
              ? "#e2e8f0"
              : n.kind === "note"
                ? "#f8fafc"
                : "rgba(203, 213, 225, 0.78)";
          const text = n.label.length > 26 && !isHot ? `${n.label.slice(0, 24)}…` : n.label;
          ctx.fillText(text, n.x, n.y + n.radius + 4 / cam.zoom);
        }

        ctx.restore();
      }

      ctx.restore();
      rafId = requestAnimationFrame(render);
    };

    rafId = requestAnimationFrame(render);
    return () => cancelAnimationFrame(rafId);
  }, [filtered, viewMode, fitCamera]);

  // Coordinate helpers
  const screenToWorld = (clientX: number, clientY: number) => {
    const canvas = canvasRef.current;
    if (!canvas) return { x: 0, y: 0 };
    const rect = canvas.getBoundingClientRect();
    const cam = cameraRef.current;
    return {
      x: (clientX - rect.left - rect.width / 2) / cam.zoom + cam.x,
      y: (clientY - rect.top - rect.height / 2) / cam.zoom + cam.y,
    };
  };

  const findNodeAt = (wx: number, wy: number): SimNode | null => {
    const pad = 8 / cameraRef.current.zoom;
    const nodes = simNodesRef.current;
    for (let i = nodes.length - 1; i >= 0; i--) {
      const n = nodes[i];
      const dx = wx - n.x;
      const dy = wy - n.y;
      const r = n.radius + pad;
      if (dx * dx + dy * dy <= r * r) return n;
    }
    return null;
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const world = screenToWorld(e.clientX, e.clientY);
    const hit = findNodeAt(world.x, world.y);
    if (hit) {
      draggingNodeRef.current = hit;
      hit.pinned = true;
      setSelectedNode(hit);
    } else {
      panningRef.current = {
        active: true,
        startX: e.clientX,
        startY: e.clientY,
        camX: cameraRef.current.x,
        camY: cameraRef.current.y,
      };
    }
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const drag = draggingNodeRef.current;
    if (drag) {
      const world = screenToWorld(e.clientX, e.clientY);
      drag.x = world.x;
      drag.y = world.y;
      return;
    }
    if (panningRef.current.active) {
      const cam = cameraRef.current;
      const dx = (e.clientX - panningRef.current.startX) / cam.zoom;
      const dy = (e.clientY - panningRef.current.startY) / cam.zoom;
      cameraRef.current = {
        ...cam,
        x: panningRef.current.camX - dx,
        y: panningRef.current.camY - dy,
      };
      return;
    }
    const world = screenToWorld(e.clientX, e.clientY);
    const hit = findNodeAt(world.x, world.y);
    hoveredIdRef.current = hit ? hit.id : null;
    if (canvasRef.current) {
      canvasRef.current.style.cursor = hit ? "pointer" : "grab";
    }
  };

  const handlePointerUp = () => {
    if (draggingNodeRef.current) {
      draggingNodeRef.current.pinned = false;
      draggingNodeRef.current = null;
    }
    panningRef.current.active = false;
  };

  const handleWheel = (e: React.WheelEvent<HTMLCanvasElement>) => {
    e.preventDefault();
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const cam = cameraRef.current;
    const beforeX = (e.clientX - rect.left - rect.width / 2) / cam.zoom + cam.x;
    const beforeY = (e.clientY - rect.top - rect.height / 2) / cam.zoom + cam.y;
    const factor = e.deltaY < 0 ? 1.12 : 0.89;
    const nextZoom = Math.min(3.5, Math.max(0.22, cam.zoom * factor));
    cameraRef.current = {
      zoom: nextZoom,
      x: beforeX - (e.clientX - rect.left - rect.width / 2) / nextZoom,
      y: beforeY - (e.clientY - rect.top - rect.height / 2) / nextZoom,
    };
  };

  const selectedNeighbors = useMemo(() => {
    if (!selectedNode || !data) return [];
    const byId = new Map(data.nodes.map((n) => [n.id, n]));
    const ids = new Set<string>();
    for (const e of data.edges) {
      if (e.source === selectedNode.id) ids.add(e.target);
      else if (e.target === selectedNode.id) ids.add(e.source);
    }
    return Array.from(ids)
      .map((id) => byId.get(id))
      .filter((n): n is ConstellationNode => Boolean(n))
      .sort((a, b) => b.degree - a.degree);
  }, [selectedNode, data]);

  const nodeById = useMemo(
    () => new Map((data?.nodes ?? []).map((n) => [n.id, n])),
    [data],
  );

  const selectedSimilarLinks = useMemo(() => {
    if (!selectedNode || !data) return [];
    const out: Array<{ node: ConstellationNode; weight: number; shared_terms: string[] }> = [];
    for (const e of data.edges) {
      if (e.kind !== "similar") continue;
      const otherId = e.source === selectedNode.id ? e.target : e.target === selectedNode.id ? e.source : null;
      if (!otherId) continue;
      const nb = nodeById.get(otherId);
      if (nb) {
        out.push({ node: nb, weight: e.weight ?? 0, shared_terms: e.shared_terms ?? [] });
      }
    }
    return out.sort((a, b) => b.weight - a.weight);
  }, [selectedNode, data, nodeById]);

  const selectedPrevNodes = useMemo(
    () =>
      (selectedNode?.prev_ids ?? [])
        .map((id) => nodeById.get(id))
        .filter((n): n is ConstellationNode => Boolean(n)),
    [selectedNode, nodeById],
  );

  const selectedNextNodes = useMemo(
    () =>
      (selectedNode?.next_ids ?? [])
        .map((id) => nodeById.get(id))
        .filter((n): n is ConstellationNode => Boolean(n)),
    [selectedNode, nodeById],
  );

  const launchLearn = (topic: string, notePath?: string, phaseOverride?: "probe" | "teach" | "practice") => {
    const params = new URLSearchParams();
    if (topic) params.set("topic", topic);
    if (notePath) params.set("note", notePath);
    const phase = phaseOverride ?? (learnMode === "practice" ? "practice" : undefined);
    if (phase) params.set("phase", phase);
    navigate(`/learn?${params.toString()}`);
  };

  const filteredTableRows = useMemo(() => {
    const rows = data?.notes_table ?? [];
    const q = search.trim().toLowerCase();
    return rows.filter((r) => {
      if (clusterFilter !== "all" && r.folder !== clusterFilter) return false;
      if (q && !r.title.toLowerCase().includes(q) && !r.concepts.some((c) => c.toLowerCase().includes(q))) {
        return false;
      }
      return true;
    });
  }, [data, clusterFilter, search]);

  return (
    <div className="relative flex h-[calc(100vh-1rem)] w-full flex-col overflow-hidden bg-[#09090d] text-zinc-100">
      {/* Top Floating Bar (LearnHarness style) */}
      <div className="z-20 flex flex-wrap items-center justify-between gap-2 border-b border-white/10 bg-[#0d0d14]/90 px-4 py-2.5 backdrop-blur-md">
        <div className="flex items-center gap-2.5">
          <div className="flex items-center gap-1.5 text-sm font-semibold tracking-tight text-white">
            <GitBranch className="h-4 w-4 text-purple-400" />
            Knowledge Graph
          </div>
          <span className="hidden text-xs text-zinc-500 sm:inline">
            {filtered.nodes.length} nodes · {filtered.edges.length} links · topics &amp; notes only
          </span>
        </div>

        {/* Center Search */}
        <div className="relative w-64 max-w-full">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-zinc-500" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search nodes or notes..."
            className="w-full rounded-full border border-white/15 bg-white/5 py-1.5 pl-8 pr-3 text-xs text-zinc-100 placeholder:text-zinc-500 focus:border-purple-400/60 focus:outline-none"
          />
        </div>

        {/* Right Controls */}
        <div className="flex items-center gap-1.5 text-xs">
          <div className="flex rounded-full border border-white/15 bg-white/5 p-0.5">
            <button
              type="button"
              onClick={() => setViewMode("graph")}
              className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 transition ${
                viewMode === "graph" ? "bg-white/15 text-white" : "text-zinc-400 hover:text-white"
              }`}
            >
              <GitBranch className="h-3 w-3" />
              Graph
            </button>
            <button
              type="button"
              onClick={() => setViewMode("table")}
              className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 transition ${
                viewMode === "table" ? "bg-white/15 text-white" : "text-zinc-400 hover:text-white"
              }`}
            >
              <Table2 className="h-3 w-3" />
              Notes ({data?.notes_table.length ?? 0})
            </button>
          </div>

          {viewMode === "graph" && (
            <>
              <button
                type="button"
                onClick={() => setShowHeadings((v) => !v)}
                className={`rounded-full border px-2.5 py-1 transition ${
                  showHeadings
                    ? "border-purple-400/40 bg-purple-500/15 text-purple-200"
                    : "border-white/15 bg-white/5 text-zinc-400 hover:text-white"
                }`}
                title="Show or hide note section headings"
              >
                Headings
              </button>
              <button
                type="button"
                onClick={fitCamera}
                className="inline-flex items-center gap-1 rounded-full border border-white/15 bg-white/5 px-2.5 py-1 text-zinc-300 hover:bg-white/10"
                title="Fit graph to screen"
              >
                <Maximize2 className="h-3 w-3" />
                Fit
              </button>
            </>
          )}

          <button
            type="button"
            onClick={() => void handleSyncNotes()}
            disabled={syncing}
            className="inline-flex items-center gap-1 rounded-full border border-white/15 bg-white/5 px-2.5 py-1 text-zinc-200 hover:bg-white/10 disabled:opacity-50"
            title="Re-scan notes and refresh graph"
          >
            <RefreshCw className={`h-3 w-3 ${syncing ? "animate-spin" : ""}`} />
            {syncing ? "Syncing…" : "Sync Notes"}
          </button>

          {data?.recommended_next && (
            <button
              type="button"
              onClick={() =>
                launchLearn(
                  data.recommended_next!.full_label,
                  data.recommended_next!.rel_path,
                  "probe",
                )
              }
              className="inline-flex items-center gap-1.5 rounded-full bg-purple-600 px-3 py-1 font-medium text-white shadow-lg shadow-purple-500/25 hover:bg-purple-500"
              title={`${data.recommended_next.reason}: ${data.recommended_next.full_label}`}
            >
              <Sparkles className="h-3 w-3" />
              Study Next
            </button>
          )}
        </div>
      </div>

      {/* Folder Cluster Filter Strip */}
      {data && data.clusters.length > 0 && (
        <div className="z-10 flex flex-wrap items-center gap-1.5 border-b border-white/5 bg-[#0b0b11]/80 px-4 py-1.5 text-[11px]">
          <button
            type="button"
            onClick={() => setClusterFilter("all")}
            className={`rounded-full px-2.5 py-0.5 transition ${
              clusterFilter === "all"
                ? "bg-white/15 font-medium text-white"
                : "text-zinc-400 hover:text-zinc-200"
            }`}
          >
            All Folders
          </button>
          {data.clusters.map((cl) => {
            const st = clusterStyle(cl);
            return (
              <button
                key={cl}
                type="button"
                onClick={() => setClusterFilter(cl)}
                className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 transition ${
                  clusterFilter === cl
                    ? "bg-white/15 font-medium text-white"
                    : "text-zinc-400 hover:text-zinc-200"
                }`}
              >
                <span className="h-2 w-2 rounded-full" style={{ backgroundColor: st.accent }} />
                {st.label}
              </button>
            );
          })}
          <button
            type="button"
            onClick={() => setGapsOnly((v) => !v)}
            className={`rounded-full border px-2.5 py-0.5 transition ${
              gapsOnly
                ? "border-amber-400/50 bg-amber-500/20 font-medium text-amber-200"
                : "border-white/10 text-zinc-400 hover:text-zinc-200"
            }`}
            title="Highlight only notes with detected gaps"
          >
            Gaps Only
          </button>
          <span className="ml-auto hidden items-center gap-3 text-[10px] text-zinc-500 md:flex">
            <span className="inline-flex items-center gap-1">
              <span className="h-2 w-2 rounded-full bg-rose-500" /> Note
            </span>
            <span className="inline-flex items-center gap-1">
              <span className="h-2.5 w-2.5 rounded-full border border-slate-300/60 bg-slate-400/40" /> Shared Concept
            </span>
            <span className="inline-flex items-center gap-1">
              <span className="h-1.5 w-1.5 rounded-full bg-purple-400" /> Topic Heading
            </span>
          </span>
        </div>
      )}

      {/* Main Content Area */}
      <div ref={containerRef} className="relative min-h-[520px] flex-1 overflow-hidden">
        {loading && !data ? (
          <div className="flex h-full items-center justify-center gap-2 text-xs text-zinc-400">
            <Loader2 className="h-4 w-4 animate-spin" />
            Building your Knowledge Graph…
          </div>
        ) : error ? (
          <div className="flex h-full flex-col items-center justify-center gap-2 px-6 text-center text-xs text-rose-300">
            <p>{error}</p>
            <button
              type="button"
              onClick={() => void loadGraph()}
              className="rounded-lg border border-white/15 px-3 py-1.5 text-zinc-200 hover:bg-white/10"
            >
              Retry
            </button>
          </div>
        ) : viewMode === "graph" ? (
          <>
            <canvas
              ref={canvasRef}
              onPointerDown={handlePointerDown}
              onPointerMove={handlePointerMove}
              onPointerUp={handlePointerUp}
              onPointerLeave={handlePointerUp}
              onWheel={handleWheel}
              className="block h-full w-full touch-none"
            />

            {/* Floating Selected Node Inspector */}
            {selectedNode && (
              <div className="absolute right-4 top-4 z-20 w-72 rounded-xl border border-white/15 bg-[#12121b]/95 p-3.5 text-xs shadow-2xl backdrop-blur-md">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <span className="inline-block rounded bg-white/10 px-1.5 py-0.5 text-[10px] uppercase tracking-wider text-zinc-300">
                      {selectedNode.kind === "concept"
                        ? "Shared Concept"
                        : selectedNode.kind === "note"
                          ? selectedNode.source || "Note"
                          : "Topic Heading"}
                    </span>
                    <h3 className="mt-1.5 text-sm font-semibold text-white leading-snug">
                      {selectedNode.full_label}
                    </h3>
                    <p className="mt-0.5 text-[11px] text-zinc-400">
                      {clusterStyle(selectedNode.cluster).label} · {selectedNode.degree} connections
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setSelectedNode(null)}
                    className="rounded p-1 text-zinc-400 hover:bg-white/10 hover:text-white"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>

                <div className="mt-3 flex gap-1.5">
                  <button
                    type="button"
                    onClick={() =>
                      launchLearn(
                        selectedNode.full_label,
                        selectedNode.rel_path && selectedNode.source !== "PDF"
                          ? selectedNode.rel_path
                          : undefined,
                        "probe",
                      )
                    }
                    className="inline-flex flex-1 items-center justify-center gap-1 rounded-lg bg-purple-600 px-2.5 py-1.5 font-medium text-white hover:bg-purple-500"
                    title="Start with diagnostic probe questions to find where you're lacking"
                  >
                    <Sparkles className="h-3 w-3" />
                    Probe &amp; Diagnose
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      launchLearn(
                        selectedNode.full_label,
                        selectedNode.rel_path && selectedNode.source !== "PDF"
                          ? selectedNode.rel_path
                          : undefined,
                        "teach",
                      )
                    }
                    className="inline-flex items-center gap-1 rounded-lg border border-white/15 px-2.5 py-1.5 text-zinc-200 hover:bg-white/10"
                  >
                    Teach
                  </button>
                  {selectedNode.rel_path && (
                    <button
                      type="button"
                      onClick={() => navigate("/notes")}
                      className="inline-flex items-center gap-1 rounded-lg border border-white/15 px-2 py-1.5 text-zinc-300 hover:bg-white/10"
                      title="Open in Notes"
                    >
                      <BookOpen className="h-3 w-3" />
                    </button>
                  )}
                </div>

                {selectedNode.preview && selectedNode.preview.length > 0 && (
                  <div className="mt-2.5 rounded-lg border border-white/10 bg-white/[0.03] p-2">
                    <div className="mb-1 text-[10px] font-medium uppercase tracking-wider text-zinc-500">
                      Inside This Note
                    </div>
                    <ul className="space-y-0.5 text-[11px] text-zinc-300">
                      {selectedNode.preview.map((line, idx) => (
                        <li key={idx} className="truncate">
                          · {line}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}

                {selectedPrevNodes.length > 0 && (
                  <div className="mt-3 border-t border-white/10 pt-2.5">
                    <div className="mb-1 text-[10px] font-medium uppercase tracking-wider text-amber-300/90">
                      ← Previous / Prerequisites (if lacking)
                    </div>
                    <div className="space-y-1">
                      {selectedPrevNodes.map((nb) => (
                        <button
                          key={nb.id}
                          type="button"
                          onClick={() => setSelectedNode(nb)}
                          className="flex w-full items-center justify-between gap-2 rounded-md bg-amber-500/10 px-2 py-1 text-left text-[11px] text-amber-100 hover:bg-amber-500/20"
                        >
                          <span className="truncate">{nb.label}</span>
                          <span className="shrink-0 text-[10px] text-amber-300/80">prev</span>
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                {selectedNextNodes.length > 0 && (
                  <div className="mt-2.5 border-t border-white/10 pt-2.5">
                    <div className="mb-1 text-[10px] font-medium uppercase tracking-wider text-emerald-300/90">
                      Next Topics →
                    </div>
                    <div className="space-y-1">
                      {selectedNextNodes.map((nb) => (
                        <button
                          key={nb.id}
                          type="button"
                          onClick={() => setSelectedNode(nb)}
                          className="flex w-full items-center justify-between gap-2 rounded-md bg-emerald-500/10 px-2 py-1 text-left text-[11px] text-emerald-100 hover:bg-emerald-500/20"
                        >
                          <span className="truncate">{nb.label}</span>
                          <span className="shrink-0 text-[10px] text-emerald-300/80">next</span>
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                {selectedSimilarLinks.length > 0 && (
                  <div className="mt-2.5 border-t border-white/10 pt-2.5">
                    <div className="mb-1 text-[10px] font-medium uppercase tracking-wider text-cyan-300/90">
                      Similar Content (TF-IDF)
                    </div>
                    <div className="space-y-1.5">
                      {selectedSimilarLinks.map(({ node: nb, weight, shared_terms }) => (
                        <button
                          key={nb.id}
                          type="button"
                          onClick={() => setSelectedNode(nb)}
                          className="block w-full rounded-md bg-cyan-500/10 px-2 py-1.5 text-left hover:bg-cyan-500/20"
                        >
                          <div className="flex items-center justify-between gap-2 text-[11px] text-cyan-100">
                            <span className="truncate font-medium">{nb.label}</span>
                            <span className="shrink-0 text-[10px] text-cyan-300">
                              {Math.round(weight * 100)}%
                            </span>
                          </div>
                          {shared_terms.length > 0 && (
                            <div className="mt-0.5 truncate text-[10px] text-zinc-400">
                              shared: {shared_terms.join(", ")}
                            </div>
                          )}
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                {selectedNeighbors.length > 0 && (
                  <div className="mt-3 border-t border-white/10 pt-2.5">
                    <div className="mb-1.5 text-[10px] font-medium uppercase tracking-wider text-zinc-500">
                      Connected ({selectedNeighbors.length})
                    </div>
                    <div className="max-h-44 space-y-1 overflow-y-auto pr-1">
                      {selectedNeighbors.map((nb) => (
                        <button
                          key={nb.id}
                          type="button"
                          onClick={() => setSelectedNode(nb)}
                          className="flex w-full items-center justify-between gap-2 rounded-md px-2 py-1 text-left text-[11px] text-zinc-300 hover:bg-white/10"
                        >
                          <span className="truncate">{nb.label}</span>
                          <span className="shrink-0 text-[10px] text-zinc-500">{nb.kind}</span>
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* Bottom Floating Prompt Bar (LearnHarness style) */}
            <div className="pointer-events-none absolute inset-x-0 bottom-4 z-20 flex justify-center px-4">
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  if (!learnPrompt.trim()) return;
                  launchLearn(learnPrompt.trim());
                }}
                className="pointer-events-auto flex w-full max-w-2xl flex-col gap-2 rounded-2xl border border-white/15 bg-[#12121a]/92 p-2.5 shadow-2xl backdrop-blur-md"
              >
                <div className="flex items-center gap-2">
                  <input
                    type="text"
                    value={learnPrompt}
                    onChange={(e) => setLearnPrompt(e.target.value)}
                    placeholder="What do you want to learn?"
                    className="flex-1 bg-transparent px-2 py-1 text-sm text-white placeholder:text-zinc-500 focus:outline-none"
                  />
                  <button
                    type="submit"
                    disabled={!learnPrompt.trim()}
                    className="inline-flex h-8 w-8 items-center justify-center rounded-xl bg-zinc-200 text-zinc-900 transition hover:bg-white disabled:opacity-40"
                    title="Start Learn Harness session"
                  >
                    <CornerDownLeft className="h-4 w-4" />
                  </button>
                </div>
                <div className="flex items-center justify-between px-1 text-[11px]">
                  <div className="flex items-center gap-1 rounded-lg border border-white/10 bg-black/30 p-0.5">
                    <button
                      type="button"
                      onClick={() => setLearnMode("teach")}
                      className={`rounded-md px-2 py-0.5 font-medium tracking-wide uppercase transition ${
                        learnMode === "teach" ? "bg-white/15 text-white" : "text-zinc-500 hover:text-zinc-300"
                      }`}
                    >
                      Teach
                    </button>
                    <button
                      type="button"
                      onClick={() => setLearnMode("practice")}
                      className={`rounded-md px-2 py-0.5 font-medium tracking-wide uppercase transition ${
                        learnMode === "practice" ? "bg-white/15 text-white" : "text-zinc-500 hover:text-zinc-300"
                      }`}
                    >
                      Practice
                    </button>
                  </div>
                  <span className="text-[10px] text-zinc-500">
                    Drag nodes · Scroll to zoom · Click any node to learn
                  </span>
                </div>
              </form>
            </div>
          </>
        ) : (
          /* Notes Table View */
          <div className="h-full overflow-y-auto p-4">
            <div className="mx-auto max-w-5xl overflow-hidden rounded-xl border border-white/10 bg-[#101018]">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-white/10 bg-white/[0.03] text-[11px] text-zinc-400">
                  <tr>
                    <th className="px-4 py-2.5 font-medium">Title</th>
                    <th className="px-3 py-2.5 font-medium">Folder</th>
                    <th className="px-3 py-2.5 font-medium">Source</th>
                    <th className="px-3 py-2.5 font-medium text-right">Topics</th>
                    <th className="px-3 py-2.5 font-medium text-right">Connections</th>
                    <th className="px-3 py-2.5 font-medium text-right">Updated</th>
                    <th className="px-4 py-2.5 font-medium text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-white/5">
                  {filteredTableRows.map((row) => (
                    <tr key={row.id} className="hover:bg-white/[0.03]">
                      <td className="px-4 py-2.5">
                        <div className="font-medium text-zinc-100">{row.title}</div>
                        {row.concepts.length > 0 && (
                          <div className="mt-1 flex flex-wrap gap-1">
                            {row.concepts.map((c) => (
                              <span
                                key={c}
                                className="rounded bg-purple-500/15 px-1.5 py-0.5 text-[10px] text-purple-200"
                              >
                                {c}
                              </span>
                            ))}
                          </div>
                        )}
                      </td>
                      <td className="px-3 py-2.5">
                        <span className="rounded bg-white/10 px-2 py-0.5 text-[10px] text-zinc-300">
                          {clusterStyle(row.folder).label}
                        </span>
                      </td>
                      <td className="px-3 py-2.5 text-zinc-400">
                        <span className="inline-flex items-center gap-1">
                          <FileText className="h-3 w-3" />
                          {row.source}
                        </span>
                      </td>
                      <td className="px-3 py-2.5 text-right text-zinc-300">{row.headings_count}</td>
                      <td className="px-3 py-2.5 text-right font-medium text-zinc-200">
                        {row.connections}
                      </td>
                      <td className="px-3 py-2.5 text-right text-zinc-400">{row.updated_at}</td>
                      <td className="px-4 py-2.5 text-right">
                        <button
                          type="button"
                          onClick={() =>
                            launchLearn(row.title.replace(/_/g, " "), row.source !== "PDF" ? row.rel_path : undefined)
                          }
                          className="inline-flex items-center gap-1 rounded-md border border-purple-400/30 bg-purple-500/15 px-2 py-1 text-[11px] text-purple-200 hover:bg-purple-500/25"
                        >
                          <Sparkles className="h-3 w-3" />
                          Learn
                        </button>
                      </td>
                    </tr>
                  ))}
                  {filteredTableRows.length === 0 && (
                    <tr>
                      <td colSpan={7} className="px-4 py-8 text-center text-zinc-500">
                        No notes match this filter.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
