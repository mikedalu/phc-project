import { db } from '@/db';
import type { TariffRow } from '@/db/types';

/**
 * Seeded price list (00017_seed_tariffs.sql + 00030 drug tariffs).
 *
 * Normally the tariff rows arrive through sync. The fallback keeps a device
 * that already had a pull cursor before a table/price list changed billable at
 * the seeded price until the sync brings the rows.
 */
interface FallbackTariff {
  name: string;
  category: string;
  priceMinor: number;
}

const FALLBACK_TARIFFS: Record<string, FallbackTariff> = {
  REG: { name: 'New patient registration', category: 'registration', priceMinor: 100000 },
  CONSULT: { name: 'General consultation', category: 'consultation', priceMinor: 200000 },
  CONSULT_ANC: { name: 'Antenatal consultation', category: 'consultation', priceMinor: 150000 },
  LAB_MP: { name: 'Malaria parasite test', category: 'lab', priceMinor: 150000 },
  LAB_FBC: { name: 'Full blood count', category: 'lab', priceMinor: 250000 },
  LAB_URIN: { name: 'Urinalysis', category: 'lab', priceMinor: 100000 },
  LAB_RBS: { name: 'Random blood sugar', category: 'lab', priceMinor: 80000 },
  LAB_WIDAL: { name: 'Widal test', category: 'lab', priceMinor: 120000 },
  LAB_GXP: { name: 'GeneXpert (TB)', category: 'lab', priceMinor: 500000 },
  DRUG_DISP: { name: 'Dispensing fee', category: 'drug', priceMinor: 50000 },
  WARD_DAY: { name: 'Ward bed per day', category: 'ward', priceMinor: 300000 },
  PROC_DRESS: { name: 'Wound dressing', category: 'procedure', priceMinor: 180000 },
  DRUG_ACT: {
    name: 'Artemether/Lumefantrine 20/120mg',
    category: 'drug',
    priceMinor: 180000,
  },
  DRUG_AMOX: { name: 'Amoxicillin 500mg', category: 'drug', priceMinor: 15000 },
  DRUG_PARA: { name: 'Paracetamol 500mg', category: 'drug', priceMinor: 5000 },
  DRUG_ORS: { name: 'Oral rehydration salts', category: 'drug', priceMinor: 20000 },
  DRUG_METRO: { name: 'Metronidazole 400mg', category: 'drug', priceMinor: 10000 },
  DRUG_IBU: { name: 'Ibuprofen 400mg', category: 'drug', priceMinor: 8000 },
  DRUG_ZINC: { name: 'Zinc sulfate 20mg', category: 'drug', priceMinor: 10000 },
  DRUG_ALBEN: { name: 'Albendazole 400mg', category: 'drug', priceMinor: 30000 },
  DRUG_CIPRO: { name: 'Ciprofloxacin 500mg', category: 'drug', priceMinor: 15000 },
};

const TEST_TARIFFS: Record<string, string> = {
  MP: 'LAB_MP',
  FBC: 'LAB_FBC',
  URIN: 'LAB_URIN',
  RBS: 'LAB_RBS',
  WIDAL: 'LAB_WIDAL',
  GENEXP: 'LAB_GXP',
};

export interface ResolvedTariff {
  tariffId: string | null;
  code: string;
  name: string;
  category: string;
  priceMinor: number;
}

/** Looks up the active tariff row, falling back to the seeded price. */
export async function resolveTariff(code: string): Promise<ResolvedTariff | null> {
  const fallback = FALLBACK_TARIFFS[code];
  try {
    const row = await db.tariffs.where('code').equals(code).first();
    if (row && row.isActive && !row.deletedAt) {
      return {
        tariffId: row.id,
        code: row.code,
        name: row.name,
        category: row.category,
        priceMinor: row.unitPriceMinor,
      };
    }
  } catch {
    // Older replica before the tariffs table upgrade; use the fallback below.
  }
  if (!fallback) return null;
  return {
    tariffId: null,
    code,
    name: fallback.name,
    category: fallback.category,
    priceMinor: fallback.priceMinor,
  };
}

export interface ResolvedLabTariff {
  tariffId: string | null;
  tariffCode: string | null;
  priceMinor: number;
}

/** Resolves the price to snapshot onto a lab order's charge. */
export async function resolveLabTariff(testCode: string): Promise<ResolvedLabTariff> {
  const tariffCode = TEST_TARIFFS[testCode];
  if (!tariffCode) return { tariffId: null, tariffCode: null, priceMinor: 0 };
  const tariff = await resolveTariff(tariffCode);
  if (!tariff) return { tariffId: null, tariffCode, priceMinor: 0 };
  return {
    tariffId: tariff.tariffId,
    tariffCode: tariff.code,
    priceMinor: tariff.priceMinor,
  };
}
export interface TariffOption {
  code: string;
  name: string;
  category: string;
  priceMinor: number;
}

/**
 * The price-list picker options: synced tariff rows override the seeded
 * fallbacks, and fallbacks fill in prices added by newer migrations before the
 * device has pulled them.
 */
export function buildTariffOptions(rows: TariffRow[]): TariffOption[] {
  const byCode = new Map<string, TariffOption>();
  for (const [code, fallback] of Object.entries(FALLBACK_TARIFFS)) {
    byCode.set(code, {
      code,
      name: fallback.name,
      category: fallback.category,
      priceMinor: fallback.priceMinor,
    });
  }
  for (const row of rows) {
    if (!row.isActive || row.deletedAt) continue;
    byCode.set(row.code, {
      code: row.code,
      name: row.name,
      category: row.category,
      priceMinor: row.unitPriceMinor,
    });
  }
  return [...byCode.values()].sort(
    (a, b) => a.category.localeCompare(b.category) || a.name.localeCompare(b.name),
  );
}
