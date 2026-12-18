-- 2026-12-18: Add cart_items table for persistent cart storage
-- This table stores cart items per user, supporting upsert with conflict key (user_id, product_id, size, color)

CREATE TABLE IF NOT EXISTS public.cart_items (
  id UUID DEFAULT gen_random_uuid() PRIMARY KEY,
  user_id UUID NOT NULL REFERENCES public.profiles(user_id) ON DELETE CASCADE,
  product_id UUID NOT NULL REFERENCES public.products(id) ON DELETE CASCADE,
  size TEXT NOT NULL DEFAULT 'M',
  color TEXT,
  qty INTEGER NOT NULL DEFAULT 1,
  bundle_id UUID,
  created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
  updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

-- Unique constraint for upsert conflict key: user_id, product_id, size, color
CREATE UNIQUE INDEX IF NOT EXISTS cart_items_user_product_size_color_idx
ON public.cart_items (user_id, product_id, size, color);

-- Enable RLS
ALTER TABLE public.cart_items ENABLE ROW LEVEL SECURITY;

-- RLS policy: Users can only view their own cart items
CREATE POLICY "Users can view own cart items" ON public.cart_items
FOR SELECT TO authenticated
USING (auth.uid() = user_id);

-- RLS policy: Users can insert their own cart items
CREATE POLICY "Users can insert own cart items" ON public.cart_items
FOR INSERT TO authenticated
WITH CHECK (auth.uid() = user_id);

-- RLS policy: Users can update their own cart items
CREATE POLICY "Users can update own cart items" ON public.cart_items
FOR UPDATE TO authenticated
USING (auth.uid() = user_id)
WITH CHECK (auth.uid() = user_id);

-- RLS policy: Users can delete their own cart items
CREATE POLICY "Users can delete own cart items" ON public.cart_items
FOR DELETE TO authenticated
USING (auth.uid() = user_id);