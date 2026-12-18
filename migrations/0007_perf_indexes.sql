-- 性能索引：避免首页/画廊排序时全表扫描 + 临时 B-tree
CREATE INDEX IF NOT EXISTS resources_status_like_idx ON resources(status, like_count DESC, created_at DESC);
CREATE INDEX IF NOT EXISTS resources_status_origin_created_idx ON resources(status, origin, created_at DESC);
CREATE INDEX IF NOT EXISTS resources_status_category_like_idx ON resources(status, category, like_count DESC);
