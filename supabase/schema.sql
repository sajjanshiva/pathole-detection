-- PotholeWatch — Supabase schema
-- Run this once in a NEW Supabase project: SQL Editor > New query > paste > Run.

create table if not exists public.potholes (
    id                 text primary key,
    created_at         timestamptz not null default now(),
    updated_at         timestamptz not null default now(),

    area               text not null default 'Unknown area',
    region             text,
    latitude           double precision not null,
    longitude          double precision not null,

    confidence         real not null default 0,
    severity           text not null default 'Moderate'
                       check (severity in ('Minor', 'Moderate', 'Severe')),
    priority           text not null default 'Low'
                       check (priority in ('Low', 'Medium', 'High')),
    report_count       integer not null default 1 check (report_count >= 1),
    source             text check (source in ('camera', 'upload')),

    -- first photo of the pothole (never replaced); file name inside uploads/
    image_path         text,

    status             text not null default 'Reported'
                       check (status in ('Reported', 'In Progress', 'Repaired')),
    status_updated_at  timestamptz,
    -- photo the admin uploads when the pothole is repaired; file name inside uploads/
    after_image_path   text,
    repaired_at        timestamptz
);

create index if not exists potholes_created_at_idx on public.potholes (created_at desc);
create index if not exists potholes_area_idx       on public.potholes (area);
create index if not exists potholes_status_idx     on public.potholes (status);

-- Row Level Security on, with no public policies.
-- Only the Flask backend (using the service_role key from .env) can read or write.
alter table public.potholes enable row level security;
