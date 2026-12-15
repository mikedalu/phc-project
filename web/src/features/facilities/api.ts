import { apiGet, apiPatch } from '@/lib/api';

export interface FacilitySettings {
  id: string;
  name: string;
  code: string;
  lga: string | null;
  state: string | null;
  address: string | null;
  phone: string | null;
  currencyCode: string;
  currencyMinorUnits: number;
  timezone: string;
  isActive: boolean;
  hasIssuedDocuments: boolean;
}

export interface FacilityUpdate {
  name: string;
  code: string;
  lga: string;
  state: string;
  address: string;
  phone: string;
  currencyCode: string;
  timezone: string;
}

export async function getFacility(): Promise<FacilitySettings> {
  const { data } = await apiGet<{ facility: FacilitySettings }>('/admin/facility');
  return data.facility;
}

export async function updateFacility(input: FacilityUpdate): Promise<FacilitySettings> {
  const { data } = await apiPatch<{ facility: FacilitySettings }>('/admin/facility', input);
  return data.facility;
}
