import { useEffect, useState } from "react";
import { bodyCareControlBase } from "../../api/bodyCareClient";

type Status = { live:boolean; saved:string[]; hint:string; mode:string; note:string };

export function PhoneLegCamera({port}: {port:number}) {
  const [state,setState] = useState<Status>();
  const [qr,setQr] = useState("");
  const [busy,setBusy] = useState(false);
  const [error,setError] = useState("");
  const base = bodyCareControlBase(port);
  useEffect(() => {
    let disposed = false;
    let timer = 0;
    async function refresh() {
      try {
        const res = await fetch(base+"/health",{cache:"no-store",signal:AbortSignal.timeout(1800)});
        const {phone} = await res.json();
        if (!disposed) {
          setState(phone);
          if (phone?.live || phone?.note==="Disconnected") setQr("");
        }
      } catch { if (!disposed) { setState(undefined); setQr(""); } }
      if (!disposed) timer = window.setTimeout(refresh,900);
    }
    void refresh();
    return () => { disposed=true; window.clearTimeout(timer); };
  },[base]);
  async function command(action:string) {
    setBusy(true);
    setError("");
    try {
      const res = await fetch(base+"/phone/"+action,{method:"POST",cache:"no-store",signal:AbortSignal.timeout(3000)});
      if (!res.ok) throw Error();
      const data = await res.json();
      setState(data);
      setQr(data.qr ? await (await import("qrcode")).toDataURL(data.qr,{width:224,margin:4}) : "");
    } catch { setError("Check the PC hub, laptop camera and Wi-Fi, then try again."); }
    finally { setBusy(false); }
  }
  if (!state) return null;
  const button = (id:string,text:string) => <button type="button" disabled={busy || !!state.mode}
    className="rounded-lg border border-border px-3 py-2 hover:bg-accent/40 disabled:opacity-50"
    onClick={() => void command(id)}>{text}</button>;
  return <section className="rounded-xl border border-border/60 p-3 space-y-2 text-xs">
    <div className="flex flex-wrap justify-between gap-2">
      <strong>Under-desk phone camera</strong>
      <span className="text-sky-300">{state.live ? "Connected · "+(state.hint==="sit"?"Seated legs":state.hint==="stand"?"Standing legs":state.note) : state.note}</span>
    </div>
    <p className="text-muted-foreground leading-relaxed">{state.live ?
      "Keep the phone fixed. Sit normally and capture sitting, then stand and capture standing. Hold each for two seconds. Recalibrate if the phone moves." :
      "On the same Wi-Fi, open Android Settings → Under-desk camera. Scan the code and start the camera. Keep CALT open on the phone."}</p>
    {qr && <img src={qr} width={224} height={224} className="mx-auto rounded-lg" alt="Temporary camera pairing code"/>}
    <div className="flex gap-2 flex-wrap">
      {state.live ? <>
        {button("sit","Capture sitting"+(state.saved.includes("sit")?" ✓":""))}
        {button("stand","Capture standing"+(state.saved.includes("stand")?" ✓":""))}
      </> : button("pair",qr?"Refresh code":"Pair phone")}
      {(state.live || qr || state.note==="Signal lost") && button("disconnect","Disconnect")}
    </div>
    {error && <p role="alert">{error}</p>}
    <p className="text-muted-foreground">Encrypted stream · PC analysis · No recording · References clear on disconnect</p>
  </section>;
}
