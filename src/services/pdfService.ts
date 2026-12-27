import jsPDF from 'jspdf';
import { Filesystem, Directory } from '@capacitor/filesystem';
import { Share } from '@capacitor/share';
import { Capacitor } from '@capacitor/core';
import type { FleetBillingEvent } from '../types';
import { googleRoute, googleStaticMap } from '../lib/googleMaps';

const MAPBOX_TOKEN = import.meta.env.VITE_MAPBOX_TOKEN as string;

export interface RideReceiptData {
  passengerName:   string;
  driverName:      string;
  driverPlate:     string;
  vehicleColor?:   string;
  vehicleModel?:   string;
  rideId:          string;
  acceptedAt:      string;   // ISO
  startedAt:       string;
  completedAt:     string;
  originAddress:   string;
  destAddress:     string;
  originLat:       number;
  originLng:       number;
  destLat:         number;
  destLng:         number;
  distanceKm:      number;
  durationMin:     number;
  priceKz:         number;
  trafficFactor:   number;   // >1.3 = engarrafamento
  vehicleType:     'standard' | 'moto' | 'comfort' | 'xl';
  trackPoints?:    Array<{ lat: number; lng: number }>;
}

export interface ContractData {
  id: string;
  title: string;
  contract_type: 'school' | 'family' | 'corporate';
  address: string;
  origin_lat?: number;
  origin_lng?: number;
  origin_address?: string;
  dest_lat?: number;
  dest_lng?: number;
  dest_address?: string;
  route_polyline?: string | null;
  route_distance_km?: number | null;
  route_duration_min?: number | null;
  time_start: string;
  time_end: string;
  km_accumulated: number;
  bonus_kz: number;
  route_deviation_alert: boolean;
  max_deviation_km: number;
  parent_monitoring: boolean;
  start_date?: string | null;
  end_date?: string | null;
  renewal_enabled?: boolean;
  contact_name?: string | null;
  contact_phone?: string | null;
  credit_remaining_kz?: number | null;
  payment_status?: string | null;
  pauses?: Array<{ start: string; end: string; label?: string }>;
  trips?: Array<{ date?: string | null; origin?: string | null; dest?: string | null; status?: string | null; price?: number | null }>;
}

export interface FleetBillingPdfData {
  fleetId: string;
  plan: 'free' | 'pro' | 'elite';
  activeCars: number;
  totalSpentThisMonth: number;
  costPerCar: number;
  items: FleetBillingEvent[];
}

// ── Busca imagem do mapa como base64 ────────────────────────────────────────
async function getMapImageBase64(data: RideReceiptData): Promise<string | null> {
  if (!MAPBOX_TOKEN) return null;
  try {
    const overlays: string[] = [];

    // Se houver traço de GPS, desenhar a rota real como polyline.
    // O Mapbox Static API aceita path-{width}+{color}-{opacity}({lon,lat;lon,lat;...}).
    if (data.trackPoints && data.trackPoints.length >= 2) {
      // Simplificação por subamostragem: no máximo 80 pontos para não estourar o URL.
      const step = Math.max(1, Math.ceil(data.trackPoints.length / 80));
      const pts: string[] = [];
      for (let i = 0; i < data.trackPoints.length; i += step) {
        const p = data.trackPoints[i];
        if (!p) continue;
        pts.push(`${p.lng.toFixed(5)},${p.lat.toFixed(5)}`);
      }
      // Garantir que o último ponto está incluído
      const last = data.trackPoints[data.trackPoints.length - 1];
      if (last) {
        const lastStr = `${last.lng.toFixed(5)},${last.lat.toFixed(5)}`;
        if (pts[pts.length - 1] !== lastStr) pts.push(lastStr);
      }

      overlays.push(`path-4+1D9E75-0.8(${pts.join(';')})`);
    }

    // Pin de partida
    overlays.push(`pin-l-a+1D9E75(${data.originLng},${data.originLat})`);
    // Pin de chegada
    overlays.push(`pin-l-b+E24B4A(${data.destLng},${data.destLat})`);

    const url = [
      'https://api.mapbox.com/styles/v1/mapbox/dark-v11/static',
      overlays.join(','),
      'auto/580x220@2x',
      `?padding=50&access_token=${MAPBOX_TOKEN}`,
    ].join('/');

    const res = await fetch(url);
    if (!res.ok) return null;
    const blob = await res.blob();
    return new Promise(resolve => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result as string);
      reader.onerror = () => resolve(null);
      reader.readAsDataURL(blob);
    });
  } catch (err) {
    console.warn('[pdfService] fallback:', err);
    return null;
  }
}

// ── Formata hora em PT ───────────────────────────────────────────────────────
function fmtTime(iso: string): string {
  return new Date(iso).toLocaleTimeString('pt-PT', { hour: '2-digit', minute: '2-digit' });
}
function fmtDate(iso: string): string {
  return new Date(iso).toLocaleDateString('pt-AO', { day: '2-digit', month: 'long', year: 'numeric' });
}

// ── Gera o PDF e devolve base64 ──────────────────────────────────────────────
export async function buildReceiptPDF(data: RideReceiptData): Promise<string> {
  const doc   = new jsPDF({ unit: 'mm', format: 'a4', orientation: 'portrait' });
  const W     = 210;
  const MARGIN = 15;
  let y       = 0;

  // ── Cabeçalho ──────────────────────────────────────────────────────────────
  doc.setFillColor(10, 10, 10);
  doc.rect(0, 0, W, 42, 'F');

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(24);
  doc.setTextColor(255, 255, 255);
  doc.text('ZENITH', MARGIN, 18);

  doc.setFontSize(8);
  doc.setFont('helvetica', 'normal');
  doc.setTextColor(180, 180, 180);
  doc.text('RIDE', MARGIN + 38, 18);
  doc.text('RECIBO DE CORRIDA', MARGIN, 26);
  doc.text(`Ref: #${data.rideId.substring(0, 8).toUpperCase()}`, MARGIN, 33);

  doc.setTextColor(150, 150, 150);
  doc.text(fmtDate(data.completedAt), W - MARGIN, 26, { align: 'right' });

  y = 52;

  // ── Linha divisória ─────────────────────────────────────────────────────────
  doc.setDrawColor(230, 230, 230);
  doc.setLineWidth(0.3);
  doc.line(MARGIN, y - 2, W - MARGIN, y - 2);

  // ── Participantes ───────────────────────────────────────────────────────────
  doc.setFillColor(248, 248, 248);
  doc.roundedRect(MARGIN, y, W - MARGIN * 2, 28, 3, 3, 'F');

  const halfX = MARGIN + (W - MARGIN * 2) / 2;

  doc.setFontSize(7);
  doc.setFont('helvetica', 'normal');
  doc.setTextColor(140, 140, 140);
  doc.text('PASSAGEIRO', MARGIN + 6, y + 7);
  doc.text('MOTORISTA', halfX + 4, y + 7);

  doc.setFontSize(10);
  doc.setFont('helvetica', 'bold');
  doc.setTextColor(20, 20, 20);
  doc.text(data.passengerName, MARGIN + 6, y + 15);
  doc.text(data.driverName, halfX + 4, y + 15);

  doc.setFontSize(8);
  doc.setFont('helvetica', 'normal');
  doc.setTextColor(120, 120, 120);
  doc.text('Passageiro', MARGIN + 6, y + 22);
  const vehicleInfo = [
    data.driverPlate ? `Matrícula: ${data.driverPlate}` : null,
    data.vehicleColor ? `${data.vehicleColor}` : null,
    data.vehicleModel ? data.vehicleModel : null,
  ].filter(Boolean).join(' · ');
  doc.text(vehicleInfo || 'Motorista Zenith', halfX + 4, y + 22);

  y += 36;

  // ── Rota ────────────────────────────────────────────────────────────────────
  doc.setFontSize(7);
  doc.setFont('helvetica', 'bold');
  doc.setTextColor(100, 100, 100);
  doc.text('PARTIDA', MARGIN, y);

  doc.setFontSize(10);
  doc.setFont('helvetica', 'normal');
  doc.setTextColor(20, 20, 20);
  y += 5;
  const originLines = doc.splitTextToSize(data.originAddress, W - MARGIN * 2 - 10);
  doc.text(originLines, MARGIN + 4, y);
  y += originLines.length * 5 + 3;

  // Seta
  doc.setTextColor(29, 158, 117); // verde
  doc.setFontSize(12);
  doc.text('↓', MARGIN + 1, y);
  y += 6;

  doc.setFontSize(7);
  doc.setFont('helvetica', 'bold');
  doc.setTextColor(100, 100, 100);
  doc.text('DESTINO', MARGIN, y);

  doc.setFontSize(10);
  doc.setFont('helvetica', 'normal');
  doc.setTextColor(20, 20, 20);
  y += 5;
  const destLines = doc.splitTextToSize(data.destAddress, W - MARGIN * 2 - 10);
  doc.text(destLines, MARGIN + 4, y);
  y += destLines.length * 5 + 8;

  // ── Mapa ─────────────────────────────────────────────────────────────────────
  const mapBase64 = await getMapImageBase64(data);
  if (mapBase64) {
    doc.addImage(mapBase64, 'PNG', MARGIN, y, W - MARGIN * 2, 44);
    y += 49;
  }

  // ── Métricas ─────────────────────────────────────────────────────────────────
  doc.setFillColor(248, 248, 248);
  doc.roundedRect(MARGIN, y, W - MARGIN * 2, 26, 3, 3, 'F');

  const hasTraffic = data.trafficFactor >= 1.3;
  const cols = [
    { label: 'DISTÂNCIA',   value: `${data.distanceKm.toFixed(1)} km` },
    { label: 'DURAÇÃO',     value: `${data.durationMin} min` },
    { label: 'VEÍCULO',     value: data.vehicleType === 'moto' ? 'Moto-táxi' : data.vehicleType.charAt(0).toUpperCase() + data.vehicleType.slice(1) },
    { label: 'TRÁFEGO',     value: hasTraffic ? `×${data.trafficFactor.toFixed(1)} \uD83D\uDED1` : 'Normal \u2713' },
  ];
  const colW = (W - MARGIN * 2) / 4;

  cols.forEach((col, i) => {
    const cx = MARGIN + i * colW + colW / 2;
    doc.setFontSize(6.5);
    doc.setFont('helvetica', 'normal');
    doc.setTextColor(140, 140, 140);
    doc.text(col.label, cx, y + 8, { align: 'center' });
    doc.setFontSize(9.5);
    if (hasTraffic && col.label === 'TRÁFEGO') doc.setTextColor(200, 0, 0);
    else doc.setTextColor(20, 20, 20);
    doc.text(col.value, cx, y + 18, { align: 'center' });
  });
  y += 33;

  // ── Cronologia ───────────────────────────────────────────────────────────────
  doc.setFontSize(7);
  doc.setFont('helvetica', 'bold');
  doc.setTextColor(100, 100, 100);
  doc.text('CRONOLOGIA', MARGIN, y);
  y += 6;

  const timeline = [
    { label: 'Motorista aceitou a corrida', iso: data.acceptedAt },
    { label: 'Viagem iniciada',              iso: data.startedAt },
    { label: 'Chegada ao destino',           iso: data.completedAt },
  ];
  timeline.forEach(t => {
    doc.setFontSize(8.5);
    doc.setFont('helvetica', 'normal');
    doc.setTextColor(50, 50, 50);
    doc.text(`\u2022 ${t.label}`, MARGIN + 2, y);
    doc.setTextColor(120, 120, 120);
    doc.text(fmtTime(t.iso), W - MARGIN, y, { align: 'right' });
    y += 6;
  });
  y += 6;

  // ── Preço total ──────────────────────────────────────────────────────────────
  doc.setFillColor(10, 10, 10);
  doc.roundedRect(MARGIN, y, W - MARGIN * 2, 22, 3, 3, 'F');

  doc.setFontSize(8);
  doc.setFont('helvetica', 'normal');
  doc.setTextColor(160, 160, 160);
  doc.text('TOTAL PAGO', MARGIN + 6, y + 9);
  doc.text('Kwanza Angolano', MARGIN + 6, y + 15);

  doc.setFontSize(17);
  doc.setFont('helvetica', 'bold');
  doc.setTextColor(255, 255, 255);
  doc.text(`${Math.round(data.priceKz).toLocaleString('pt-PT')} AOA`, W - MARGIN - 4, y + 14, { align: 'right' });

  y += 30;

  // ── Agradecimento ────────────────────────────────────────────────────────────
  doc.setFontSize(10);
  doc.setFont('helvetica', 'bold');
  doc.setTextColor(20, 20, 20);
  doc.text(`Obrigado por viajar com a Zenith Ride, ${data.passengerName.split(' ')[0]}.`, MARGIN, y);
  y += 6;
  doc.setFontSize(8);
  doc.setFont('helvetica', 'normal');
  doc.setTextColor(120, 120, 120);
  doc.text('A tua corrida foi registada. Este recibo serve como comprovativo do serviço prestado.', MARGIN, y);
  y += 10;

  // ── Rodapé + cláusula de pertences ──────────────────────────────────────────
  doc.setFontSize(6);
  doc.setFont('helvetica', 'italic');
  doc.setTextColor(160, 160, 160);
  const pertences = doc.splitTextToSize(
    'Aten\u00E7\u00E3o aos seus pertences: outros passageiros podem entrar no ve\u00EDculo. ' +
    'A Zenith Ride far\u00E1 o poss\u00EDvel por auxiliar na recupera\u00E7\u00E3o de bens esquecidos, ' +
    'mas n\u00E3o se responsabiliza por objectos deixados no ve\u00EDculo. ' +
    'Consoante a situa\u00E7\u00E3o, ser\u00E3o aplicadas ao motorista as san\u00E7\u00F5es previstas no regulamento interno.',
    W - MARGIN * 2
  );
  pertences.forEach((line: string) => {
    doc.text(line, MARGIN, y);
    y += 3.5;
  });
  y += 4;

  doc.setFontSize(6.5);
  doc.setFont('helvetica', 'normal');
  doc.setTextColor(180, 180, 180);
  doc.text('Zenith Ride \u00B7 Mobilidade Urbana Angola \u00B7 zenithride.ao', W / 2, y, { align: 'center' });
  doc.text('Este documento \u00E9 v\u00E1lido como comprovativo de servi\u00E7o prestado.', W / 2, y + 4, { align: 'center' });

  // Devolve base64 (sem o prefixo "data:application/pdf;base64,")
  return doc.output('datauristring').split(',')[1] ?? '';
}

// ── Gera o PDF de Contrato ──────────────────────────────────────────────────
export async function buildContractPDF(c: ContractData): Promise<string> {
  const doc  = new jsPDF({ unit: 'mm', format: 'a4' });
  const W    = 210;
  const M    = 15;
  let y      = 0;

  doc.setFillColor(10, 10, 10);
  doc.rect(0, 0, W, 40, 'F');
  doc.setFontSize(22); doc.setFont('helvetica', 'bold');
  doc.setTextColor(255, 255, 255);
  doc.text('ZENITH RIDE', M, 17);
  doc.setFontSize(8); doc.setFont('helvetica', 'normal');
  doc.setTextColor(180, 180, 180);
  doc.text('CONTRATO DE SERVI\u00C7O', M, 25);
  doc.text(new Date().toLocaleDateString('pt-AO'), W - M, 25, { align: 'right' });

  y = 52;
  doc.setFontSize(13); doc.setFont('helvetica', 'bold');
  doc.setTextColor(20, 20, 20);
  doc.text(c.title, M, y); y += 8;

  doc.setFontSize(8); doc.setFont('helvetica', 'normal');
  doc.setTextColor(100, 100, 100);
  const typeMap = { school: 'Escolar', family: 'Familiar', corporate: 'Empresarial' };
  const type = typeMap[c.contract_type] || 'Servi\u00E7o';
  doc.text(`Tipo: Contrato ${type}`, M, y); y += 6;
  doc.setFont('helvetica', 'bold');
  doc.setTextColor(20, 120, 60);
  doc.text('Ponto de Recolha (Onde pegam):', M, y); y += 4;
  doc.setFont('helvetica', 'normal');
  doc.setTextColor(40, 40, 40);
  const originText = c.origin_address || 'Ponto de recolha acordado';
  const originLines = doc.splitTextToSize(originText, W - M * 2);
  doc.text(originLines, M, y);
  y += originLines.length * 4 + 2;

  doc.setFont('helvetica', 'bold');
  doc.setTextColor(180, 50, 40);
  doc.text('Ponto de Destino (Onde deixam):', M, y); y += 4;
  doc.setFont('helvetica', 'normal');
  doc.setTextColor(40, 40, 40);
  const destText = c.dest_address || c.address || 'Ponto de destino acordado';
  const destLines = doc.splitTextToSize(destText, W - M * 2);
  doc.text(destLines, M, y);
  y += destLines.length * 4 + 2;
  doc.setFont('helvetica', 'normal');
  doc.setTextColor(100, 100, 100);
  doc.text(`Hor\u00E1rio: ${c.time_start} \u2014 ${c.time_end}`, M, y); y += 6;
  doc.text(`Km acumulados: ${(c.km_accumulated ?? 0).toFixed(1)} km`, M, y); y += 6;
  doc.text(`B\u00F3nus dispon\u00EDvel: ${(c.bonus_kz ?? 0).toFixed(0)} AOA`, M, y); y += 6;
  if (c.route_deviation_alert) {
    doc.text(`Alerta de desvio activo (m\u00E1x. ${c.max_deviation_km} km)`, M, y); y += 6;
  }
  if (c.start_date || c.end_date) {
    doc.text(`Vig\u00EAncia: ${c.start_date ?? '—'} at\u00E9 ${c.end_date ?? 'sem fim'}${c.renewal_enabled ? ' (renova\u00E7\u00E3o autom\u00E1tica)' : ''}`, M, y); y += 6;
  }
  if (c.contact_name || c.contact_phone) {
    doc.text(`Respons\u00E1vel: ${c.contact_name ?? '—'} ${c.contact_phone ? '\u00B7 ' + c.contact_phone : ''}`, M, y); y += 6;
  }
  if (c.credit_remaining_kz != null) {
    doc.text(`Saldo do contrato: ${Number(c.credit_remaining_kz).toLocaleString('pt-AO')} Kz`, M, y); y += 6;
  }
  if (c.pauses && c.pauses.length > 0) {
    const pauseTxt = c.pauses.map(p => `${p.start} a ${p.end}${p.label ? ' (' + p.label + ')' : ''}`).join('; ');
    const pauseLines = doc.splitTextToSize(`Pausas: ${pauseTxt}`, W - M * 2);
    doc.text(pauseLines, M, y); y += pauseLines.length * 4 + 2;
  }
  if (c.trips && c.trips.length > 0) {
    y += 2;
    doc.setFont('helvetica', 'bold'); doc.setTextColor(30, 30, 30);
    doc.text('VIAGENS DO CONTRATO', M, y); y += 5;
    doc.setFont('helvetica', 'normal'); doc.setFontSize(7); doc.setTextColor(60, 60, 60);
    for (const t of c.trips.slice(0, 20)) {
      if (y > 250) { doc.addPage(); y = 20; }
      const dt = t.date ? new Date(t.date).toLocaleDateString('pt-AO') : '—';
      const statusLbl = t.status === 'completed' ? 'Conclu\u00EDda' : t.status === 'cancelled' ? 'Cancelada' : (t.status ?? '—');
      const priceLbl = t.price != null ? `${Number(t.price).toLocaleString('pt-AO')} Kz` : '—';
      const line = `${dt}  ${t.origin ?? '—'} \u2192 ${t.dest ?? '—'}  [${statusLbl}]  ${priceLbl}`;
      doc.text(doc.splitTextToSize(line, W - M * 2), M, y);
      y += 4.2;
    }
    y += 3;
    doc.setFontSize(8);
  }
  if (c.parent_monitoring) {
    y += 3;
    doc.setFillColor(240, 250, 245);
    doc.roundedRect(M, y, W - M * 2, 14, 2, 2, 'F');
    doc.setTextColor(10, 100, 60);
    doc.setFontSize(8); doc.setFont('helvetica', 'bold');
    doc.text('Monitoriza\u00E7\u00E3o parental activa', M + 4, y + 6);
    doc.setFontSize(7); doc.setFont('helvetica', 'normal');
    doc.text('Usa o bot\u00E3o "Partilhar Rastreio" para enviar o link em tempo real.', M + 4, y + 11);
    y += 20;
  }

  // Mapa realista: rota real Google (recolha → destino) desenhada na imagem.
  if (c.dest_lat && c.dest_lng) {
    const dest = { lat: c.dest_lat, lng: c.dest_lng };
    const origin = {
      lat: c.origin_lat ?? c.dest_lat,
      lng: c.origin_lng ?? c.dest_lng,
    };
    let mapAdded = false;
    try {
      let polyline = c.route_polyline ?? '';
      let distKm = c.route_distance_km ?? null;
      let durMin = c.route_duration_min ?? null;
      if (!polyline) {
        const route = await googleRoute(origin, dest);
        if (route?.polyline) {
          polyline = route.polyline;
          distKm = route.distanceKm;
          durMin = route.durationMin;
        }
      }
      const mapData = await googleStaticMap(origin, dest, polyline, 640, 340);
      if (mapData) {
        const imgW = W - M * 2;
        const imgH = Math.round(imgW / (640 / 340) * 10) / 10; // proporção real 640x340
        if (y + 8 + imgH > 275) { doc.addPage(); y = 20; }
        doc.setFontSize(8); doc.setFont('helvetica', 'bold');
        doc.setTextColor(100, 100, 100);
        doc.text('MAPA DA ROTA REAL (RECOLHA \u2192 DESTINO)', M, y);
        if (distKm != null) {
          doc.setFont('helvetica', 'normal');
          doc.text(`${Number(distKm).toFixed(1)} km${durMin != null ? ' \u00B7 ~' + Math.round(Number(durMin)) + ' min' : ''}`, W - M, y, { align: 'right' });
        }
        y += 5;
        doc.addImage(mapData, 'PNG', M, y, imgW, imgH);
        doc.setDrawColor(200, 200, 200);
        doc.roundedRect(M, y, imgW, imgH, 2, 2, 'S');
        y += imgH + 6;
        mapAdded = true;
      }
    } catch (e) {
      console.warn('[pdfService] Mapa Google do contrato falhou:', e);
    }

    // Fallback: Mapbox estático (auxiliar) se o Google falhar.
    if (!mapAdded && MAPBOX_TOKEN) {
      try {
        const originLat = c.origin_lat ?? null;
        const originLng = c.origin_lng ?? null;
        const pins: string[] = [];
        if (originLat != null && originLng != null) {
          pins.push(`pin-l-a+1D9E75(${originLng},${originLat})`);
        }
        pins.push(`pin-l-b+E24B4A(${c.dest_lng},${c.dest_lat})`);
        const mapUrl = [
          'https://api.mapbox.com/styles/v1/mapbox/dark-v11/static',
          pins.join(','),
          'auto/580x220@2x',
          `?padding=50&access_token=${MAPBOX_TOKEN}`,
        ].join('/');
        const res = await fetch(mapUrl);
        if (res.ok) {
          const blob = await res.blob();
          const base64Map = await new Promise<string>((resolve) => {
            const reader = new FileReader();
            reader.onload = () => resolve(reader.result as string);
            reader.readAsDataURL(blob);
          });
          if (y > 225) { doc.addPage(); y = 20; }
          doc.setFontSize(8); doc.setFont('helvetica', 'bold');
          doc.setTextColor(100, 100, 100);
          doc.text('TRAJECTO CONTRATADO', M, y);
          y += 4;
          doc.addImage(base64Map, 'PNG', M, y, W - M * 2, 44);
          y += 49;
        }
      } catch (e) {
        console.warn('[pdfService] Erro ao adicionar mapa Mapbox no PDF:', e);
      }
    }
  }

  y = 255;
  doc.setFontSize(6.5); doc.setTextColor(180, 180, 180);
  doc.text('Zenith Ride \u00B7 Mobilidade Urbana Angola', W / 2, y, { align: 'center' });

  return doc.output('datauristring').split(',')[1] ?? '';
}

export async function buildFleetBillingPDF(data: FleetBillingPdfData): Promise<string> {
  const doc = new jsPDF({ unit: 'mm', format: 'a4', orientation: 'portrait' });
  const W = 210;
  const M = 15;
  let y = 0;

  doc.setFillColor(10, 10, 10);
  doc.rect(0, 0, W, 38, 'F');
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(22);
  doc.setTextColor(255, 255, 255);
  doc.text('ZENITH FLEET', M, 17);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8);
  doc.setTextColor(190, 190, 190);
  doc.text('RELATORIO DE FATURACAO', M, 25);
  doc.text(new Date().toLocaleDateString('pt-AO'), W - M, 25, { align: 'right' });

  y = 50;
  doc.setFillColor(248, 248, 248);
  doc.roundedRect(M, y, W - M * 2, 30, 4, 4, 'F');

  const summaryCols = [
    { label: 'Plano', value: data.plan.toUpperCase() },
    { label: 'Carros activos', value: String(data.activeCars) },
    { label: 'Total do mes', value: `${Math.round(data.totalSpentThisMonth).toLocaleString('pt-AO')} Kz` },
  ];
  const summaryWidth = (W - M * 2) / summaryCols.length;

  summaryCols.forEach((item, index) => {
    const x = M + summaryWidth * index + summaryWidth / 2;
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7);
    doc.setTextColor(130, 130, 130);
    doc.text(item.label.toUpperCase(), x, y + 8, { align: 'center' });
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(11);
    doc.setTextColor(20, 20, 20);
    doc.text(item.value, x, y + 18, { align: 'center' });
  });

  y += 40;
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(12);
  doc.setTextColor(20, 20, 20);
  doc.text('Resumo operacional', M, y);

  y += 8;
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9);
  doc.setTextColor(90, 90, 90);
  doc.text(`Frota #${data.fleetId.slice(0, 8).toUpperCase()}`, M, y);
  y += 6;
  doc.text(`Custo medio por carro: ${Math.round(data.costPerCar).toLocaleString('pt-AO')} Kz`, M, y);
  y += 10;

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(11);
  doc.setTextColor(20, 20, 20);
  doc.text('Historico de cobrancas', M, y);
  y += 6;

  doc.setFillColor(245, 245, 245);
  doc.roundedRect(M, y, W - M * 2, 10, 2, 2, 'F');
  doc.setFontSize(8);
  doc.setTextColor(100, 100, 100);
  doc.text('MES', M + 4, y + 6.5);
  doc.text('PLANO', M + 64, y + 6.5);
  doc.text('CARROS', M + 108, y + 6.5);
  doc.text('VALOR', W - M - 4, y + 6.5, { align: 'right' });
  y += 14;

  data.items.forEach((item) => {
    if (y > 270) {
      doc.addPage();
      y = 20;
    }

    doc.setDrawColor(235, 235, 235);
    doc.line(M, y + 7, W - M, y + 7);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(9);
    doc.setTextColor(30, 30, 30);
    doc.text(
      new Date(item.billing_month).toLocaleDateString('pt-AO', { month: 'short', year: 'numeric' }),
      M + 4,
      y + 4,
    );
    doc.text(item.plan.toUpperCase(), M + 64, y + 4);
    doc.text(String(item.cars_count), M + 112, y + 4);
    doc.text(`${Math.round(item.amount_kz).toLocaleString('pt-AO')} Kz`, W - M - 4, y + 4, { align: 'right' });
    y += 12;
  });

  y = Math.min(y + 8, 278);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(6.5);
  doc.setTextColor(170, 170, 170);
  doc.text('Zenith Fleet · Relatorio financeiro gerado automaticamente.', W / 2, y, { align: 'center' });

  return doc.output('datauristring').split(',')[1] ?? '';
}

// ── Generic Save File ───────────────────────────────────────────────────────
export async function saveFile(base64: string, fileName: string, directory: any = Directory.Documents): Promise<string> {
  if (Capacitor.isNativePlatform()) {
    const result = await Filesystem.writeFile({
      path:      fileName,
      data:      base64,
      directory,
      encoding:  'base64' as any,
      recursive: true,
    });
    return result.uri;
  }

  const byteChars = atob(base64);
  const byteArray = new Uint8Array(byteChars.length);
  for (let i = 0; i < byteChars.length; i++) byteArray[i] = byteChars.charCodeAt(i);
  const blob = new Blob([byteArray], { type: 'application/pdf' });
  const url  = URL.createObjectURL(blob);
  const a    = document.createElement('a');
  a.href = url; a.download = fileName; a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
  return url;
}

// ── Generic Share File ──────────────────────────────────────────────────────
export async function shareFile(uriOrBase64: string, fileName: string, options: { title: string; text?: string; dialogTitle?: string }): Promise<void> {
  if (Capacitor.isNativePlatform()) {
    await Share.share({
      title:       options.title,
      text:        options.text,
      url:          uriOrBase64,
      dialogTitle: options.dialogTitle ?? 'Partilhar ficheiro',
    });
  } else {
    if (navigator.share) {
      try {
        const base64Data = uriOrBase64.includes(',') ? (uriOrBase64.split(',')[1] ?? '') : uriOrBase64;
        const byteChars = atob(base64Data);
        const byteArray = new Uint8Array(byteChars.length);
        for (let i = 0; i < byteChars.length; i++) byteArray[i] = byteChars.charCodeAt(i);
        const file = new File([byteArray], fileName, { type: 'application/pdf' });
        await navigator.share({
          title: options.title,
          text:  options.text,
          files: [file],
        });
      } catch (err) {
        console.warn('[pdfService] render:', err);
      }
    }
  }
}

// ── Guarda no telemóvel (específico para recibos) ───────────────────────────
export async function saveReceiptToPhone(base64: string, rideId: string): Promise<string> {
  const fileName = `zenith_recibo_${rideId.substring(0, 8)}.pdf`;
  return saveFile(base64, fileName, Directory.Documents);
}

// ── Partilha o ficheiro (específico para recibos) ───────────────────────────
export async function shareReceipt(uri: string, rideId: string): Promise<void> {
  return shareFile(uri, `zenith_recibo_${rideId.substring(0, 8)}.pdf`, {
    title: 'Recibo Zenith Ride',
    text:  `Recibo da corrida #${rideId.substring(0, 8).toUpperCase()} \u2014 Zenith Ride`,
    dialogTitle: 'Partilhar ou guardar recibo',
  });
}

// ── Função principal: gera + guarda + partilha em 1 passo ────────────────────
// ✅ BUG #10 CORRIGIDO: paths nativo e web completamente separados
export async function generateAndShareReceipt(
  data: RideReceiptData,
  mode: 'save' | 'share'
): Promise<void> {
  const base64 = await buildReceiptPDF(data);
  const fileName = `zenith_recibo_${data.rideId.substring(0, 8)}.pdf`;

  if (mode === 'share') {
    if (Capacitor.isNativePlatform()) {
      // Nativo: gravar em cache temporária e partilhar URI
      const uri = await saveFile(base64, fileName, Directory.Cache);
      await shareReceipt(uri, data.rideId);
    } else {
      // ✅ BUG #10 CORRIGIDO: Web — partilhar base64 directamente,
      // SEM saveReceiptToPhone (que fazia download automático indesejado)
      await shareFile(base64, fileName, {
        title: 'Recibo Zenith Ride',
        text:  `Recibo da corrida #${data.rideId.substring(0, 8).toUpperCase()} — ${data.priceKz.toLocaleString('pt-AO')} Kz`,
      });
    }
  } else {
    // Apenas guardar
    await saveReceiptToPhone(base64, data.rideId);
  }
}
