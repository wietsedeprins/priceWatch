import type { Country } from "./format";
import type { PricePoint } from "./chart";

export interface Paginated<T> {
  data: T[];
  pagination: { page: number; pageSize: number; total: number; totalPages: number };
}

export interface ProductRule {
  id: string;
  type: string;
  thresholdPrice: string | null;
  percentage: string | null;
  enabled: boolean;
}

export interface Product {
  id: string;
  productId: string;
  name: string;
  brand: string | null;
  model: string | null;
  category: string | null;
  imageUrl: string | null;
  condition: "NEW" | "REFURBISHED" | "USED";
  identifiers: { type: string; value: string; country: Country | null }[];
  active: boolean;
  frequency: "DAILY" | "MANUAL";
  countries: Country[];
  rules: ProductRule[];
  addedAt: string;
}

export interface Offer {
  id: string;
  retailer: { id: string; name: string };
  url: string;
  country: Country;
  condition: string;
  productPrice: string;
  shippingCost: string | null;
  shippingKnown: boolean;
  totalPrice: string;
  inStock: boolean | null;
  matchScore: string | null;
  verified: boolean;
  lastCheckedAt: string | null;
}

export interface PriceStats {
  bestTotalPrice: string | null;
  bestOfferId: string | null;
  previousBestPrice: string | null;
  changePercent: string | null;
  lowestEver: string | null;
  lastCheckedAt: string | null;
  lastCheckStatus: string;
  lastCheckStartedAt: string | null;
}

export interface ProductDetail extends Product {
  offerCount: number;
  bestOffer: Offer | null;
  bestVerifiedOffer: Offer | null;
  priceStats: PriceStats | null;
}

export interface Check {
  id: string;
  trigger: string;
  status: string;
  offersFound: number;
  offersEligible: number;
  bestTotalPrice: string | null;
  changePercent: string | null;
  alertsCreated: number;
  errorMessage: string | null;
  startedAt: string;
  finishedAt: string | null;
}

export interface Settings {
  name: string | null;
  email: string;
  timezone: string;
  dailyCheckTime: string;
  dailyReport: boolean;
  productLimit: number;
  activeProducts: number;
}

export interface SavingsProduct {
  productId: string;
  name: string;
  currentBestPrice: string | null;
  highestBestPrice: string | null;
  lowestEver: string | null;
  changePercent: string | null;
  thresholdPrice: string | null;
  distanceToThreshold: string | null;
  belowThreshold: boolean;
  savings: string | null;
  lastCheckedAt: string | null;
  lastCheckStatus: string | null;
}

export interface SavingsReport {
  days: number;
  totals: { products: number; belowThreshold: number; savings: string };
  products: SavingsProduct[];
}

export interface AlertRow {
  id: string;
  productId: string;
  productName: string;
  ruleType: string;
  status: string;
  observedPrice: string;
  thresholdPrice: string | null;
  offer: { url: string; retailer: string; country: string } | null;
  createdAt: string;
  resolvedAt: string | null;
}

export interface PriceSeries {
  countries: Country[];
  points: PricePoint[];
}
