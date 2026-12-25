import { useEffect, useRef, useState } from "react";
import { ScanFace } from "lucide-react";
import { bodyCareControlBase } from "../../api/bodyCareClient";

type Point = [number, number, number];
type Frame = { layout?:number[][]; screen?:string; objects?: string[] | null; gestures?: string[] | null; hint: "sit" | "stand" | "unknown"; chair: boolean | null; chairVisible: boolean; reason: string; width: number; height: number; face: Point[]; body: (Point | null)[] };
type Topology = { edges: number[][]; lines: number[][] };
const bones = [[11,12],[11,13],[13,15],[12,14],[14,16],[11,23],[12,24],[23,24],
  [23,25],[25,27],[24,26],[26,28],[27,31],[28,32],[27,29],[28,30],[29,31],[30,32],[15,17],[15,19],[15,21],[17,19],[16,18],[16,20],[16,22],[18,20]];

// Fill only missing joints. These points never enter the posture classifier.
function figure(frame: Frame) {
  const joints = frame.body.slice();
  const l = joints[11], r = joints[12];
  if (!l || !r) return joints;
  const span = Math.max(Math.hypot(l[0]-r[0],l[1]-r[1]),
    frame.face.length ? Math.abs(frame.face[234][0]-frame.face[454][0])*2 : 0);
  if (span < 8) return joints;
  const x = (l[0]+r[0])/2, y = (l[1]+r[1])/2;
  const seated = frame.hint === "sit" || (frame.hint === "unknown" && frame.chair && frame.reason === "Uncertain");
  for (const side of [0,1]) {
    const sign = (side ? -1 : 1)*(l[0] < r[0] ? -1 : 1);
    const hip = joints[23+side] ??= [x+sign*.34*span,y+1.28*span,(l[2]+r[2])/2];
    const foot = joints[27+side];
    const knee = joints[25+side] ??= foot
      ? [(hip[0]+foot[0])/2,(hip[1]+foot[1])/2,(hip[2]+foot[2])/2]
      : [hip[0]+sign*span*(seated ? .5 : .06),hip[1]+span*(seated ? .24 : 1.08),hip[2]-(seated ? span : 0)];
    const ankle = joints[27+side] ??= [knee[0]+sign*.04*span,knee[1]+span,knee[2]];
    joints[31+side] ??= [ankle[0]+sign*.27*span,ankle[1]+.11*span,ankle[2]-.34*span];
  }
  return joints;
}

function draw(canvas: HTMLCanvasElement, frame: Frame, mesh: Topology, pose: boolean, degrees: number) {
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  const w = canvas.clientWidth, h = canvas.clientHeight;
  const dpr = Math.min(window.devicePixelRatio, 2);
  if (canvas.width !== Math.round(w*dpr) || canvas.height !== Math.round(h*dpr)) {
    canvas.width = Math.round(w*dpr);
    canvas.height = Math.round(h*dpr);
  }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);
  const {body} = frame;
  const full = pose ? figure(frame) : [];
  const l = full[11], r = full[12];
  let activePanel: Point[] = [];
  const furniture: Point[][] = [];
  let neck: Point[] = [];
  let face = frame.face;
  if (l && r) {
    const span = Math.max(12,Math.hypot(l[0]-r[0],l[1]-r[1]),
      face.length ? Math.abs(face[234][0]-face[454][0])*2 : 0);
    const anchor: Point = [(l[0]+r[0])/2,(l[1]+r[1])/2,(l[2]+r[2])/2];
    const at = (x:number,y:number,z:number):Point =>
      [anchor[0]+span*x,anchor[1]+span*y,anchor[2]+span*z];
    if (face[152]) {
      // Keep the chin close to the shoulder midpoint even when pose depth drifts.
      const chin = face[152];
      const clamp = (v:number,min:number,max:number) => Math.max(min,Math.min(max,v));
      const target = at(clamp((chin[0]-anchor[0])/span,-.32,.32),
        clamp((chin[1]-anchor[1])/span,-.32,-.1),
        clamp(((body[0]?.[2] ?? anchor[2])-anchor[2])/span,-.42,-.1));
      face = face.map(([x,y,z]):Point => [x-chin[0]+target[0],y-chin[1]+target[1],z-chin[2]+target[2]]);
      neck = [target,anchor];
    }
    const seated = frame.hint === "sit" || (frame.hint === "unknown" && frame.chair && frame.reason === "Uncertain");
    const floor = seated ? 2.63 : 3.47;
    const seat = floor-1.25, desk = floor-1.85;
    const back = seated ? .35 : 1.25;
    for (const side of [-1,1]) {
      const x = side*.64;
      furniture.push([at(x,floor,back),at(x,seat-1.42,back),at(-x,seat-1.42,back)],
        [at(x,seat,back),at(x,seat,back-1.07),at(x,floor,back-1.07)],
        [at(x,seat,back),at(-x,seat,back),at(-x,seat,back-1.07),at(x,seat,back-1.07)],
        [at(side*1.55,floor,-.7),at(side*1.55,desk,-.7),at(side*1.55,desk,-2.1),at(side*1.55,floor,-2.1)],
        [at(-1.55,desk,-1.4+side*.7),at(1.55,desk,-1.4+side*.7)]);
    }
    // Estimated physical positions. Windows supplies ordering and aspect ratios.
    const layout = frame.layout?.length ? frame.layout.slice(0,3) : [[16,9]];
    layout.forEach(([width,height],i) => {
      const side = i-(layout.length-1)/2;
      const x = side*1.31, z = -1.88+Math.abs(side)*.28;
      const half = height>width ? .37 : side<0 ? .52 : .72;
      const base = desk-(side<0 ? .09 : .22);
      const top = base-2*half*height/width;
      const panel = (u:number,y:number) => at(x+u,y,z+side*u*.36);
      furniture.push([at(x,desk,z),at(x,base,z)]);
      const outline = [panel(-half,base),panel(half,base),panel(half,top),panel(-half,top),panel(-half,base)];
      furniture.push(outline);
      if (frame.screen === "screen"+(i+1)) activePanel = outline;
    });
    // Keyboard, mouse and chair base.
    furniture.push([at(-.56,desk,-.91),at(.56,desk,-.91),at(.56,desk,-1.26),at(-.56,desk,-1.26),at(-.56,desk,-.91)],
      [at(.77,desk,-.96),at(.93,desk,-.96),at(.93,desk,-1.2),at(.77,desk,-1.2),at(.77,desk,-.96)]);
    for (const side of [-1,1]) {
      furniture.push([at(.64*side,seat,back-.8),at(.64*side,seat-.47,back-.8),at(.64*side,seat-.47,back)]);
    }
  }
  const all = [...face,...full.slice(11).filter((p): p is Point => !!p),...furniture.flat()];
  if (!all.length) return;
  const mid = (values: number[]) => (Math.min(...values)+Math.max(...values))/2;
  const cx = mid(all.map(p => p[0])), cy = mid(all.map(p => p[1])), cz = mid(all.map(p => p[2]));
  const angle = degrees*Math.PI/180;
  const radius = Math.max(1,...all.map(([x,,z]) => Math.hypot(cx-x,cz-z)));
  const height = Math.max(1,...all.map(p => Math.abs(p[1]-cy)));
  const scale = .44*Math.min(w/radius,h/height);
  function project([x,y,z]: Point) {
    const u = cx-x, v = cz-z;
    return [w/2 + scale*(u*Math.cos(angle)+v*Math.sin(angle)), h/2 + scale*(y-cy)];
  }
  function stroke(points: (number[] | null)[], pairs: number[][], color: string, width: number) {
    ctx!.beginPath();
    for (const [i,j] of pairs) {
      const a = points[i], b = points[j];
      if (!a || !b) continue;
      ctx!.moveTo(a[0],a[1]);
      ctx!.lineTo(b[0],b[1]);
    }
    ctx!.strokeStyle = color;
    ctx!.lineWidth = width;
    ctx!.stroke();
  }
  ctx.setLineDash([4,4]);
  for (const line of furniture) {
    stroke(line.map(project),line.slice(1).map((_,i) => [i,i+1]),"#9cbad08c",1.25);
  }
  stroke(neck.map(project),[[0,1]],"#f5bf70",2);
  ctx.setLineDash([]);
  if (activePanel.length) stroke(activePanel.map(project),[[0,1],[1,2],[2,3],[3,4]],"#5eead4",2);
  const points = face.map(project);
  stroke(points,mesh.edges,pose ? "#55daca33" : "#59e3cf66",0.75);
  stroke(points,mesh.lines,"#a7fff0",pose ? 1 : 1.6);
  if (pose) {
    const joints = full.map(p => p && project(p));
    if (joints[11] && joints[12] && joints[23] && joints[24]) {
      ctx.beginPath();
      for (const i of [11,12,24,23]) ctx.lineTo(joints[i]![0],joints[i]![1]);
      ctx.closePath();
      ctx.fillStyle="#65d8fa19";
      ctx.fill();
    }
    const observed = ([i,j]: number[]) => !!body[i] && !!body[j];
    ctx.setLineDash([5,5]);
    stroke(joints,bones.filter(pair => !observed(pair)),"#f5bf70",2);
    ctx.setLineDash([]);
    stroke(joints,bones.filter(observed),"#67cafa",3);
    ctx.fillStyle = "#dbf5ff";
    for (const i of new Set(bones.flat())) {
      const p = joints[i];
      if (!p) continue;
      ctx.beginPath();
      ctx.fillStyle = body[i] ? "#dbf5ff" : "#f5bf70";
      ctx.arc(p[0],p[1],3,0,Math.PI*2);
      ctx.fill();
    }
  }
}

export function BodyCarePreview({port,layout,screen}: {port?: number; layout?:number[][]; screen?:string}) {
  const displays = useRef({layout,screen});
  displays.current = {layout,screen};
  const canvas = useRef<HTMLCanvasElement>(null);
  const [pose,setPose] = useState(true);
  const [objects,setObjects] = useState("");
  const [gestures,setGestures] = useState("");
  const [status,setStatus] = useState("");
  const [angle,setAngle] = useState(32);
  const [message,setMessage] = useState("Connecting…");
  const [pinned,setPinned] = useState(false);
  const latest = useRef<{frame: Frame; mesh: Topology} | null>(null);
  const view = useRef({pose,angle,pinned});
  useEffect(() => {
    view.current = {pose,angle,pinned};
    const data = latest.current;
    if (canvas.current && data) draw(canvas.current,data.frame,data.mesh,pose,angle);
  },[pose,angle,pinned]);
  useEffect(() => {
    latest.current = null;
    setPinned(false);
    setObjects("");
    setGestures("");
    setMessage("Connecting…");
    const el = canvas.current;
    if (!port || !el) return;
    const controller = new AbortController();
    let timer = 0, visible = false, running = false;
    let topology: Topology | undefined;
    const clear = (text: string, keepLabels = false) => {
      if (!keepLabels) {
        setObjects("");
        setGestures("");
      }
      latest.current = null;
      setPinned(false);
      el.width = el.width;
      setMessage(text);
    };
    async function read(path: string) {
      const res = await fetch(bodyCareControlBase(port) + path, {
        cache: "no-store", signal: AbortSignal.any([controller.signal, AbortSignal.timeout(1200)]),
      });
      if (!res.ok) throw Error("Preview unavailable");
      return res.json();
    }
    const poll = async () => {
      if (!visible || document.hidden || running || controller.signal.aborted) return;
      running = true;
      let delay = 80;
      try {
        if (view.current.pinned) { delay = 150; return; }
        const mesh: Topology = topology ?? await read("/topology");
        topology = mesh;
        const {frame}: {frame: Frame | null} = await read("/mesh");
        if (!visible || document.hidden || controller.signal.aborted) return;
        if (view.current.pinned) return;
        const {pose,angle} = view.current;
        if (frame) {
          setObjects(frame.objects == null ? "Unavailable" : frame.objects.join(" · ") || "None detected");
          setGestures(frame.gestures == null ? "Unavailable" : frame.gestures.join(" · ") || "None detected");
        }
        if (!frame) clear("Waiting for camera…");
        else if (!frame.face.length && !(pose && frame.body.slice(11).some(Boolean)))
          clear(pose ? (frame.chairVisible ? "Chair visible · Step into view" : "Step into view for posture tracking") : "Look toward the camera", true);
        else {
          Object.assign(frame, displays.current);
          latest.current = {frame,mesh};
          draw(el,frame,mesh,pose,angle);
          const label = frame.hint === "sit" ? "Sitting" : frame.hint === "stand" ? "Standing" : "Unknown";
          const chair = frame.chair == null ? "Chair check unavailable" : frame.chair ? "Chair aligned" : frame.chairVisible ? "Chair nearby" : "No chair detected";
          setStatus(label + " · " + (frame.reason || "Restart camera") + " · " + chair);
          setMessage("");
        }
      } catch {
        if (!controller.signal.aborted) clear("Preview unavailable. Stop and restart the camera.");
        delay = 1500;
      } finally {
        running = false;
        if (visible && !document.hidden && !controller.signal.aborted)
          timer = window.setTimeout(poll,delay);
      }
    };
    const refresh = () => {
      window.clearTimeout(timer);
      if (visible && !document.hidden) void poll();
      else clear("Connecting…");
    };
    const observer = new IntersectionObserver(([entry]) => {visible = entry.isIntersecting; refresh();});
    observer.observe(el);
    document.addEventListener("visibilitychange",refresh);
    return () => {
      controller.abort();
      observer.disconnect();
      document.removeEventListener("visibilitychange",refresh);
      window.clearTimeout(timer);
    };
  },[port]);
  return <div className="rounded-xl overflow-hidden border border-white/10 bg-[#081522] text-slate-200">
    <div className="flex items-center justify-between gap-2 p-2 text-xs">
      <span className="flex items-center gap-2 pl-2"><ScanFace size={16} className="text-teal-300"/>Mirror</span>
      <div className="flex gap-1">{["3D face","Posture"].map((label,i) =>
        <button key={label} type="button" aria-pressed={pose === !!i} onClick={() => {setPinned(false); setAngle(i ? 32 : 0); setPose(!!i);}}
          className={"rounded-md px-3 py-1.5 " + (pose === !!i ? "bg-teal-300/15 text-teal-200" : "hover:bg-white/10")}>{label}</button>)}</div>
    </div>
    <div className="relative grid place-items-center" style={{background:"radial-gradient(ellipse at center,#123947,transparent 72%)"}}>
      {port && <canvas ref={canvas} aria-label={pose ? "Live body landmarks" : "Live 3D face mesh"}
        className="block w-full" style={{height:pose ? 360 : 280}}/>}
      {(!port || message) && <div className={"text-center text-xs text-slate-300 " + (port ? "absolute" : "py-6")}>
        {port ? message : "Start camera to see your live " + (pose ? "posture" : "face mesh") + "."}</div>}
    </div>
    {port && objects && <div className="mx-3 mt-2 grid gap-2 rounded-lg border border-slate-700/60 bg-slate-900/60 p-3 text-xs">
      <div className="flex gap-3"><span className="w-24 shrink-0 text-slate-400">{pinned ? "Pinned objects" : "In view"}</span>
        <span className="text-teal-200">{objects}</span></div>
      <div className="flex gap-3"><span className="w-24 shrink-0 text-slate-400">{pinned ? "Pinned gesture" : "Hand gesture"}</span>
        <span className="text-sky-200">{gestures}</span></div>
    </div>}
    {port && pose && !message && <div className="text-center text-xs space-y-2 pt-2">
      <div>{pinned ? "Pinned · " : ""}{status}</div>
      <div className="flex flex-wrap justify-center gap-4 text-[11px]">
        <span className="text-sky-300">━ Visible joints</span>
        <span className="text-amber-300">┄ Estimated joints</span>
        <span className="text-slate-400">┄ Chair, desk & monitor · estimated layout</span>
      </div>
    </div>}
    {port && <div className="flex flex-wrap items-center justify-center gap-3 text-xs px-3 pt-2">
      <button type="button" aria-pressed={pinned} disabled={!!message}
        className="rounded-md bg-teal-300/15 text-teal-200 px-3 py-1.5 disabled:opacity-40"
        onClick={() => setPinned(v => !v)}>{pinned ? "Resume live" : "Pin mesh"}</button>
      <label className="flex items-center gap-3">Rotate<input type="range" min="0" max="360" value={angle}
        className="accent-teal-300" onChange={e => setAngle(Number(e.target.value))}/><span className="tabular-nums w-8">{angle}°</span></label>
      <button type="button" className="text-teal-200" onClick={() => setAngle(0)}>Reset</button>
    </div>}
    <p className="text-center text-[11px] text-slate-400 p-3">{pinned ? "Pinned in memory · Tracking continues. " : ""}Rotate the visible mesh. Hidden surfaces are unavailable.</p>
  </div>;
}
