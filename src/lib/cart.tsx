import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { toast } from "sonner";
import type { Product } from "./products";
import { getEffectiveProductBasePrice, getWholesaleTier } from "./wholesale-pricing";
import { useAuth } from "./auth";
import { supabase } from "@/integrations/supabase/client";
import { getSupabaseAdmin } from "./supabase-admin.server";

export type CartItem = {
  id: string;
  name: string;
  price: number;
  retailPrice: number;
  image: string;
  size: string;
  color?: string;
  qty: number;
  isBulk?: boolean;
  bundleId?: string; // New: group identifier for bundle items
};

type CartContextValue = {
  items: CartItem[];
  count: number;
  subtotal: number;
  open: boolean;
  setOpen: (v: boolean) => void;
  addItem: (
    product: Product,
    size?: string,
    color?: string,
    qty?: number,
    isBulk?: boolean,
    bundleId?: string,
    customPrice?: number,
  ) => void;
  updateQty: (key: string, qty: number) => void;
  removeItem: (key: string) => void;
  clear: () => void;
};

const CartContext = createContext<CartContextValue | null>(null);

const STORAGE_KEY = "sa_cart";
const SYNC_DELAY_MS = 5000;

const itemKey = (id: string, size: string, color?: string, bundleId?: string) =>
  bundleId ? `${bundleId}::${id}-${size}-${color || "none"}` : `${id}-${size}-${color || "none"}`;

function safeMoney(value: number, fallback = 0) {
  return Number.isFinite(value) ? value : fallback;
}

function isPayablePrice(value: number) {
  return Number.isFinite(value) && value > 0;
}

function repriceWholesaleGroups(items: CartItem[]) {
  // Wholesale pricing groups are defined by bundleId only. The quantity for
  // each group is aggregated across every product in the bundle and the tier
  // price per piece is applied uniformly to all items in that group. Separate
  // bulk-order bundles are never combined with each other.
  const quantities = new Map<string, number>();
  for (const item of items) {
    if (item.isBulk && item.bundleId) {
      quantities.set(item.bundleId, (quantities.get(item.bundleId) ?? 0) + item.qty);
    }
  }

  return items.map((item) => {
    if (!item.isBulk || !item.bundleId) return item;
    const tier = getWholesaleTier(quantities.get(item.bundleId) ?? 0);
    const safeRetail = safeMoney(item.retailPrice);
    const safeWholesale =
      tier?.pricePerPiece != null ? safeMoney(tier.pricePerPiece, safeRetail) : null;
    return { ...item, price: safeWholesale ?? safeRetail };
  });
}

function loadCartFromLocalStorage(): CartItem[] {
  try {
    if (typeof window === "undefined") return [];
    const stored = localStorage.getItem(STORAGE_KEY);
    if (!stored) return [];
    const parsed = JSON.parse(stored);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (it: any) =>
        it &&
        typeof it.id === "string" &&
        typeof it.qty === "number" &&
        it.id.trim().length > 0,
    ) as CartItem[];
  } catch {
    return [];
  }
}

function saveCartToLocalStorage(items: CartItem[]) {
  try {
    if (typeof window === "undefined") return;
    localStorage.setItem(STORAGE_KEY, JSON.stringify(items));
  } catch {}
}

let syncTimeout: NodeJS.Timeout | null = null;

function scheduleSupabaseSync(items: CartItem[], userId: string | null) {
  if (syncTimeout) clearTimeout(syncTimeout);
  syncTimeout = setTimeout(() => {
    doSupabaseSync(items, userId);
  }, SYNC_DELAY_MS);
}

async function doSupabaseSync(items: CartItem[], userId: string | null) {
  if (!userId || !items || items.length === 0) return;

  const supabaseAdmin = getSupabaseAdmin();
  const { error } = await supabaseAdmin
    .from("cart_items")
    .upsert(
      items.map((item) => ({
        user_id: userId,
        product_id: item.id,
        size: item.size,
        color: item.color || null,
        qty: item.qty,
        bundle_id: item.bundleId || null,
      })),
      { onConflict: "user_id,product_id,size,color" },
    );
  if (error) console.error("[Cart Supabase sync error]", error.message);
}

function useAuthStateChange(callback: (event: string, session: any) => void) {
  useEffect(() => {
    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange(callback);

    return () => {
      subscription?.unsubscribe();
    };
  }, [callback]);
}

export function CartProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<CartItem[]>(() => loadCartFromLocalStorage());
  const [open, setOpen] = useState(false);
  const { user, loading: authLoading } = useAuth();

  // Save cart to localStorage whenever items change (covers page refresh, browser reopen)
  useEffect(() => {
    saveCartToLocalStorage(items);
  }, [items]);

  // Sync to Supabase when user is signed in - debounced on cart changes
  useEffect(() => {
    if (user?.id && !authLoading) {
      scheduleSupabaseSync(items, user?.id ?? null);
    }
  }, [user, items, authLoading]);

  // Listen for auth state changes (sign in/out) to handle cart merging
  useAuthStateChange(async (event, session) => {
    if (session?.user?.id) {
      // User signed in - sync local cart to Supabase
      scheduleSupabaseSync(items, session.user.id ?? null);
    } else {
      // User signed out - keep local cart intact
      // LocalStorage cart persists; Supabase cart will be synced on next sign-in
    }
  });

  // Initial sync if user is already signed in on mount
  useEffect(() => {
    if (user?.id && !authLoading) {
      scheduleSupabaseSync(items, user?.id ?? null);
    }
  }, [user, authLoading]);

  const addItem = (
    product: Product,
    size = "M",
    color?: string,
    qty = 1,
    isBulk = false,
    bundleId?: string,
    customPrice?: number,
  ) => {
    const retailPrice = getEffectiveProductBasePrice(product);
    const safeCustom =
      customPrice != null && Number.isFinite(customPrice) && customPrice > 0 ? customPrice : null;
    const itemPrice = isBulk ? (safeCustom ?? retailPrice) : retailPrice;
    if (!isPayablePrice(itemPrice)) {
      toast.error(`${product.name} has an invalid price and cannot be added to cart.`);
      return;
    }
    setItems((arr) => {
      const key = itemKey(product.id, size, color, bundleId);
      const existing = arr.find((it) => itemKey(it.id, it.size, it.color, it.bundleId) === key);
      if (existing) {
        return repriceWholesaleGroups(
          arr.map((it) => {
            if (itemKey(it.id, it.size, it.color, it.bundleId) === key) {
              return {
                ...it,
                price: itemPrice,
                retailPrice: isPayablePrice(retailPrice) ? retailPrice : it.retailPrice,
                qty: it.qty + qty,
              };
            }
            return it;
          }),
        );
      }
      return repriceWholesaleGroups([
        ...arr,
        {
          id: product.id,
          name: product.name,
          price: itemPrice,
          retailPrice: isPayablePrice(retailPrice) ? retailPrice : itemPrice,
          image:
            (color && product.color_images?.[color]) ?? product.image ?? product.image_url ?? "",
          size,
          color,
          qty,
          isBulk,
          bundleId,
        },
      ]);
    });
    setOpen(true);
    scheduleSupabaseSync(items, user?.id ?? null);
  };

  const updateQty = (key: string, qty: number) =>
    setItems((arr) =>
      repriceWholesaleGroups(arr
        .map((it) => (itemKey(it.id, it.size, it.color, it.bundleId) === key ? { ...it, qty: Math.max(0, qty) } : it))
        .filter((it) => it.qty > 0)),
    );
  const removeItem = (key: string) =>
    setItems((arr) =>
      repriceWholesaleGroups(arr.filter((it) => itemKey(it.id, it.size, it.color, it.bundleId) !== key)),
    );
  const clear = () => {
    setItems([]);
    saveCartToLocalStorage([]);
  };

  const value = useMemo<CartContextValue>(() => {
    const count = items.reduce((s, it) => s + it.qty, 0);
    const subtotal = items.reduce((s, it) => s + safeMoney(it.price) * it.qty, 0);
    return { items, count, subtotal, open, setOpen, addItem, updateQty, removeItem, clear };
  }, [items, open]);

  return <CartContext.Provider value={value}>{children}</CartContext.Provider>;
}

export function useCart() {
  const ctx = useContext(CartContext);
  if (!ctx) throw new Error("useCart must be used inside CartProvider");
  return ctx;
}

export const cartItemKey = itemKey;