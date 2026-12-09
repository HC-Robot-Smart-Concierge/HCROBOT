-- =============================================================================
-- HC-ROBOT PostgreSQL Database Schema (Schema-Only)
-- Source PG   : PostgreSQL 17.12 on aarch64-unknown-linux-gnu, compiled by gcc (GCC) 15.2.0, 64-bit
-- Summary     : 49 tables, 3 enums, 9 sequences, 52 PK/UQ/CK, 107 indexes, 49 FKs
-- =============================================================================

SET statement_timeout = 0;
SET lock_timeout = 0;
SET client_encoding = 'UTF8';
SET standard_conforming_strings = on;
SET search_path = public, extensions;

-- =============================================================================
-- 1. Custom Enum Types
-- =============================================================================
CREATE TYPE public."actortypeenum" AS ENUM ('ROBOT', 'STAFF', 'ADMIN', 'SYSTEM', 'AI', 'GUEST');
CREATE TYPE public."logcategoryenum" AS ENUM ('AI_VOICE', 'ROBOT', 'DISPATCH', 'AUDIT', 'SYSTEM');
CREATE TYPE public."loglevelenum" AS ENUM ('DEBUG', 'INFO', 'WARNING', 'ERROR', 'CRITICAL');

-- =============================================================================
-- 2. Sequences
-- =============================================================================
CREATE SEQUENCE public."advertisement_playback_settings_id_seq" AS integer START WITH 1 INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 CACHE 1 NO CYCLE;
CREATE SEQUENCE public."audit_logs_id_seq" AS integer START WITH 1 INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 CACHE 1 NO CYCLE;
CREATE SEQUENCE public."chat_messages_id_seq" AS integer START WITH 1 INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 CACHE 1 NO CYCLE;
CREATE SEQUENCE public."endpoint_group_members_id_seq" AS integer START WITH 1 INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 CACHE 1 NO CYCLE;
CREATE SEQUENCE public."job_events_id_seq" AS integer START WITH 1 INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 CACHE 1 NO CYCLE;
CREATE SEQUENCE public."log_events_id_seq" AS integer START WITH 1 INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 CACHE 1 NO CYCLE;
CREATE SEQUENCE public."notification_user_states_id_seq" AS integer START WITH 1 INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 CACHE 1 NO CYCLE;
CREATE SEQUENCE public."order_items_id_seq" AS integer START WITH 1 INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 CACHE 1 NO CYCLE;
CREATE SEQUENCE public."wayfinding_publications_id_seq" AS integer START WITH 1 INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 CACHE 1 NO CYCLE;

-- =============================================================================
-- 3. Tables
-- =============================================================================
CREATE TABLE public."accounts" (
    "id" character varying(50) NOT NULL,
    "username" character varying(50) NOT NULL,
    "password_hash" character varying(255) DEFAULT ''::character varying NOT NULL,
    "code" character varying(20) NOT NULL,
    "full_name" character varying(100) NOT NULL,
    "role" character varying(50) DEFAULT 'STAFF'::character varying NOT NULL,
    "department_id" character varying(50),
    "default_dashboard" character varying(50) DEFAULT 'room_service'::character varying NOT NULL,
    "location" character varying(100) DEFAULT 'Main Hotel'::character varying NOT NULL,
    "status" character varying(50) DEFAULT 'available'::character varying NOT NULL,
    "avatar_url" text,
    "email" character varying(100),
    "phone" character varying(50),
    "is_fallback_agent" boolean DEFAULT false NOT NULL,
    "is_active" boolean DEFAULT true NOT NULL,
    "created_at" timestamp without time zone DEFAULT now() NOT NULL,
    "updated_at" timestamp without time zone DEFAULT now() NOT NULL,
    "department" character varying(50) DEFAULT 'General'::character varying,
    "current_tasks_count" integer DEFAULT 0 NOT NULL,
    "shift" character varying(50) DEFAULT 'Morning Shift (06:00 - 14:00)'::character varying,
    "assigned_floors" character varying(100) DEFAULT 'Floor 1 - 5'::character varying,
    "notification_channels" character varying(200) DEFAULT 'Web Dashboard, Tablet Alert'::character varying,
    "active_session_id" character varying(64)
);

CREATE TABLE public."advertisement_playback_settings" (
    "id" integer DEFAULT nextval('advertisement_playback_settings_id_seq'::regclass) NOT NULL,
    "auto_standby_enabled" boolean DEFAULT true NOT NULL,
    "idle_timeout_seconds" integer DEFAULT 60 NOT NULL,
    "revision" integer DEFAULT 0 NOT NULL
);

CREATE TABLE public."advertisements" (
    "id" character varying(50) NOT NULL,
    "title" character varying(200) NOT NULL,
    "description" text,
    "media_type" character varying(20) NOT NULL,
    "media_url" character varying(500) NOT NULL,
    "thumbnail_url" character varying(500),
    "public_id" character varying(200),
    "storage_provider" character varying(50) NOT NULL,
    "duration_seconds" integer NOT NULL,
    "priority" integer NOT NULL,
    "is_active" boolean NOT NULL,
    "display_location" character varying(50) NOT NULL,
    "created_at" timestamp without time zone NOT NULL,
    "updated_at" timestamp without time zone NOT NULL,
    "title_en" character varying(200),
    "description_en" text,
    "facility_key" character varying(80),
    "target_gender" character varying(20) DEFAULT 'ALL'::character varying,
    "target_age_group" character varying(30) DEFAULT 'ALL'::character varying,
    "auto_play" boolean DEFAULT false
);

CREATE TABLE public."alembic_version" (
    "version_num" character varying(32) NOT NULL
);

CREATE TABLE public."amenities" (
    "id" character varying(50) NOT NULL,
    "hotel_id" character varying(50) NOT NULL,
    "floor_id" character varying(50),
    "name" character varying(100) NOT NULL,
    "category" character varying(50) NOT NULL,
    "location" character varying(100) NOT NULL,
    "open_time" character varying(20) NOT NULL,
    "close_time" character varying(20) NOT NULL,
    "description" text,
    "is_active" boolean DEFAULT true NOT NULL,
    "created_at" timestamp without time zone DEFAULT CURRENT_TIMESTAMP,
    "updated_at" timestamp without time zone DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE public."audit_logs" (
    "id" integer DEFAULT nextval('audit_logs_id_seq'::regclass) NOT NULL,
    "timestamp" timestamp with time zone DEFAULT now() NOT NULL,
    "actor_type" actortypeenum NOT NULL,
    "actor_id" character varying(100) NOT NULL,
    "actor_name" character varying(150),
    "action" character varying(100) NOT NULL,
    "resource_type" character varying(100) NOT NULL,
    "resource_id" character varying(100),
    "before_state" jsonb,
    "after_state" jsonb,
    "correlation_id" character varying(100),
    "ip_address" character varying(50),
    "user_agent" character varying(255),
    "created_at" timestamp with time zone DEFAULT now() NOT NULL,
    "account_id" character varying(50)
);

CREATE TABLE public."catalog_change_requests" (
    "id" character varying(36) NOT NULL,
    "department_id" character varying(50) NOT NULL,
    "requester_id" character varying(50) NOT NULL,
    "requester_name" character varying(120) NOT NULL,
    "catalog" character varying(24) NOT NULL,
    "operation" character varying(12) NOT NULL,
    "target_id" character varying(80),
    "target_name" character varying(150) NOT NULL,
    "revision" character varying(40),
    "fields" json NOT NULL,
    "reason" text NOT NULL,
    "status" character varying(12) NOT NULL,
    "review_note" text,
    "reviewer_id" character varying(50),
    "created_at" timestamp without time zone NOT NULL,
    "reviewed_at" timestamp without time zone
);

CREATE TABLE public."chat_messages" (
    "id" integer DEFAULT nextval('chat_messages_id_seq'::regclass) NOT NULL,
    "session_id" character varying(64) NOT NULL,
    "sender" character varying(20) NOT NULL,
    "text" text NOT NULL,
    "language" character varying(20),
    "intent_action" character varying(50),
    "created_at" timestamp without time zone
);

CREATE TABLE public."chat_sessions" (
    "id" character varying(64) NOT NULL,
    "room_number" character varying(20),
    "guest_name" character varying(100),
    "is_active" boolean,
    "created_at" timestamp without time zone,
    "updated_at" timestamp without time zone,
    "account_id" character varying(50)
);

CREATE TABLE public."departments" (
    "id" character varying(50) NOT NULL,
    "code" character varying(20) NOT NULL,
    "name" character varying(100) NOT NULL,
    "description" text,
    "is_active" boolean DEFAULT true NOT NULL,
    "created_at" timestamp without time zone DEFAULT now() NOT NULL,
    "updated_at" timestamp without time zone DEFAULT now() NOT NULL
);

CREATE TABLE public."dialogue_scenarios" (
    "id" character varying(50) NOT NULL,
    "title" character varying(150) NOT NULL,
    "category" character varying(50) NOT NULL,
    "match_keywords" json NOT NULL,
    "match_type" character varying(20) NOT NULL,
    "response_vi" text NOT NULL,
    "response_en" text,
    "action_type" character varying(50) NOT NULL,
    "action_payload" json,
    "is_fast_path" boolean NOT NULL,
    "is_active" boolean NOT NULL,
    "priority" integer NOT NULL,
    "created_at" timestamp without time zone NOT NULL,
    "updated_at" timestamp without time zone NOT NULL,
    "is_system" boolean DEFAULT false,
    "is_custom_edited" boolean DEFAULT false
);

CREATE TABLE public."endpoint_group_members" (
    "id" integer DEFAULT nextval('endpoint_group_members_id_seq'::regclass) NOT NULL,
    "endpoint_id" character varying(50) NOT NULL,
    "endpoint_group_id" character varying(50) NOT NULL,
    "created_at" timestamp without time zone NOT NULL
);

CREATE TABLE public."endpoint_groups" (
    "id" character varying(50) NOT NULL,
    "name" character varying(100) NOT NULL,
    "description" text,
    "created_at" timestamp without time zone NOT NULL,
    "updated_at" timestamp without time zone NOT NULL
);

CREATE TABLE public."endpoints" (
    "id" character varying(50) NOT NULL,
    "map_id" character varying(50),
    "name" character varying(100) NOT NULL,
    "floor" character varying(50) NOT NULL,
    "x" double precision NOT NULL,
    "y" double precision NOT NULL,
    "yaw" double precision NOT NULL,
    "type" character varying(50) NOT NULL,
    "description" text,
    "created_at" timestamp without time zone NOT NULL,
    "updated_at" timestamp without time zone NOT NULL
);

CREATE TABLE public."events" (
    "id" character varying(50) NOT NULL,
    "hotel_id" character varying(50) NOT NULL,
    "title" character varying(150) NOT NULL,
    "location" character varying(100) NOT NULL,
    "start_time" timestamp without time zone NOT NULL,
    "end_time" timestamp without time zone NOT NULL,
    "description" text,
    "is_active" boolean NOT NULL,
    "created_at" timestamp without time zone NOT NULL,
    "updated_at" timestamp without time zone NOT NULL
);

CREATE TABLE public."feedbacks" (
    "id" character varying(50) NOT NULL,
    "chat_session_id" character varying(64),
    "account_id" character varying(50),
    "rating" integer NOT NULL,
    "category" character varying(50) NOT NULL,
    "comment" text,
    "guest_name" character varying(100),
    "room_number" character varying(50),
    "created_at" timestamp without time zone NOT NULL
);

CREATE TABLE public."floors" (
    "id" character varying(50) NOT NULL,
    "hotel_id" character varying(50) NOT NULL,
    "floor_number" integer NOT NULL,
    "name" character varying(100) NOT NULL,
    "description" text,
    "created_at" timestamp without time zone DEFAULT CURRENT_TIMESTAMP,
    "updated_at" timestamp without time zone DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE public."food_items" (
    "id" character varying(50) NOT NULL,
    "name" character varying(150) NOT NULL,
    "category" character varying(50) DEFAULT 'Món chính'::character varying NOT NULL,
    "description" text,
    "image_url" character varying(500),
    "prep_time_minutes" integer DEFAULT 15 NOT NULL,
    "is_available" boolean DEFAULT true NOT NULL,
    "created_at" timestamp without time zone DEFAULT (now() AT TIME ZONE 'utc'::text),
    "updated_at" timestamp without time zone DEFAULT (now() AT TIME ZONE 'utc'::text)
);

CREATE TABLE public."guest_map_layouts" (
    "floor_id" character varying(20) NOT NULL,
    "enabled" boolean NOT NULL,
    "layout" json NOT NULL,
    "updated_by" character varying(100),
    "updated_at" timestamp without time zone NOT NULL
);

CREATE TABLE public."guest_nav_layouts" (
    "map_id" character varying(100) NOT NULL,
    "layout" json NOT NULL,
    "updated_by" character varying(100),
    "updated_at" timestamp without time zone NOT NULL
);

CREATE TABLE public."guest_service_options" (
    "id" character varying(80) NOT NULL,
    "catalog" character varying(24) NOT NULL,
    "code" character varying(48) NOT NULL,
    "category" character varying(50) NOT NULL,
    "name_vi" character varying(150) NOT NULL,
    "name_en" character varying(150) NOT NULL,
    "description_vi" text,
    "description_en" text,
    "hotline" character varying(32),
    "short_code" character varying(16),
    "display_order" integer NOT NULL,
    "is_active" boolean NOT NULL,
    "created_at" timestamp without time zone NOT NULL,
    "updated_at" timestamp without time zone NOT NULL
);

CREATE TABLE public."hotels" (
    "id" character varying(50) NOT NULL,
    "name" character varying(150) NOT NULL,
    "address" character varying(255) NOT NULL,
    "phone" character varying(50),
    "email" character varying(100),
    "star_rating" integer NOT NULL,
    "description" text,
    "is_active" boolean NOT NULL,
    "created_at" timestamp without time zone NOT NULL,
    "updated_at" timestamp without time zone NOT NULL
);

CREATE TABLE public."human_support_sessions" (
    "id" character varying(50) NOT NULL,
    "session_code" character varying(30) NOT NULL,
    "room_number" character varying(50) NOT NULL,
    "guest_name" character varying(100) NOT NULL,
    "category" character varying(50) NOT NULL,
    "origin_robot_code" character varying(50) NOT NULL,
    "sentiment" character varying(50) NOT NULL,
    "wait_time_label" character varying(30) NOT NULL,
    "status" character varying(50) NOT NULL,
    "linked_request_id" character varying(50),
    "messages" json NOT NULL,
    "created_at" timestamp without time zone NOT NULL,
    "updated_at" timestamp without time zone NOT NULL,
    "chat_session_id" character varying(64),
    "account_id" character varying(50),
    "recording_url" text,
    "recording_public_id" character varying(150),
    "recording_duration" integer,
    "thumbnail_url" text,
    "call_started_at" timestamp without time zone,
    "call_ended_at" timestamp without time zone,
    "recording_status" character varying(30) DEFAULT 'ready'::character varying
);

CREATE TABLE public."job_events" (
    "id" integer DEFAULT nextval('job_events_id_seq'::regclass) NOT NULL,
    "job_id" character varying(50) NOT NULL,
    "event_type" character varying(100) NOT NULL,
    "message" text NOT NULL,
    "severity" character varying(20) DEFAULT 'INFO'::character varying NOT NULL,
    "metadata_payload" json DEFAULT '{}'::json NOT NULL,
    "created_at" timestamp without time zone DEFAULT now() NOT NULL
);

CREATE TABLE public."job_steps" (
    "id" character varying(50) NOT NULL,
    "job_id" character varying(50) NOT NULL,
    "step_index" integer NOT NULL,
    "step_type" character varying(50) NOT NULL,
    "params" json DEFAULT '{}'::json NOT NULL,
    "status" character varying(50) DEFAULT 'PENDING'::character varying NOT NULL,
    "started_at" timestamp without time zone,
    "completed_at" timestamp without time zone,
    "result_payload" json
);

CREATE TABLE public."jobs" (
    "id" character varying(50) NOT NULL,
    "job_code" character varying(30) NOT NULL,
    "title" character varying(200) NOT NULL,
    "workflow_id" character varying(50),
    "chat_session_id" character varying(64),
    "robot_id" character varying(50),
    "trigger_type" character varying(50) DEFAULT 'MANUAL'::character varying NOT NULL,
    "status" character varying(50) DEFAULT 'PENDING'::character varying NOT NULL,
    "current_step_index" integer DEFAULT 0 NOT NULL,
    "total_steps" integer DEFAULT 0 NOT NULL,
    "started_at" timestamp without time zone,
    "completed_at" timestamp without time zone,
    "error_message" text,
    "created_at" timestamp without time zone DEFAULT now() NOT NULL,
    "updated_at" timestamp without time zone DEFAULT now() NOT NULL,
    "schedule_id" character varying(50),
    "account_id" character varying(50)
);

CREATE TABLE public."log_events" (
    "id" integer DEFAULT nextval('log_events_id_seq'::regclass) NOT NULL,
    "timestamp" timestamp with time zone DEFAULT now() NOT NULL,
    "level" loglevelenum NOT NULL,
    "category" logcategoryenum NOT NULL,
    "event_type" character varying(100) NOT NULL,
    "module" character varying(150),
    "message" text NOT NULL,
    "actor_type" actortypeenum NOT NULL,
    "actor_id" character varying(100),
    "robot_id" character varying(50),
    "guest_id" character varying(100),
    "service_request_id" character varying(100),
    "conversation_id" character varying(100),
    "correlation_id" character varying(100),
    "request_id" character varying(100),
    "trace_id" character varying(100),
    "metadata_payload" jsonb,
    "ip_address" character varying(50),
    "user_agent" character varying(255),
    "created_at" timestamp with time zone DEFAULT now() NOT NULL,
    "account_id" character varying(50),
    "job_id" character varying(50),
    "staff_id" integer
);

CREATE TABLE public."maintenance_catalog_items" (
    "id" character varying(50) NOT NULL,
    "name_vi" character varying(150) NOT NULL,
    "name_en" character varying(150) NOT NULL,
    "category" character varying(50) NOT NULL,
    "priority" character varying(20) NOT NULL,
    "description_vi" text,
    "description_en" text,
    "estimated_fix_time" integer NOT NULL,
    "is_active" boolean NOT NULL,
    "display_order" integer NOT NULL,
    "created_at" timestamp without time zone NOT NULL,
    "updated_at" timestamp without time zone NOT NULL,
    "pending_changes" json
);

CREATE TABLE public."management_directives" (
    "id" character varying(50) NOT NULL,
    "code" character varying(20) NOT NULL,
    "title" character varying(200) NOT NULL,
    "department" character varying(50) NOT NULL,
    "priority" character varying(50) NOT NULL,
    "location" character varying(100) NOT NULL,
    "reported_time_label" character varying(50) NOT NULL,
    "description" character varying(500),
    "status" character varying(50) NOT NULL,
    "assigned_staff_name" character varying(100),
    "assigned_eta" character varying(20),
    "assigned_staff_avatar" character varying(500),
    "type" character varying(50) NOT NULL,
    "created_by" character varying(100) NOT NULL,
    "created_at" timestamp without time zone NOT NULL,
    "updated_at" timestamp without time zone NOT NULL,
    "assigned_account_id" character varying(50),
    "created_by_account_id" character varying(50),
    "account_id" character varying(50)
);

CREATE TABLE public."menu_items" (
    "id" character varying(50) NOT NULL,
    "menu_id" character varying(50) NOT NULL,
    "food_item_id" character varying(50),
    "name" character varying(150),
    "price" double precision DEFAULT 0.0 NOT NULL,
    "currency" character varying(10) DEFAULT 'VND'::character varying,
    "image_url" character varying(500),
    "category" character varying(50),
    "is_available" boolean DEFAULT true NOT NULL,
    "description" text,
    "display_order" integer DEFAULT 0,
    "created_at" timestamp without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updated_at" timestamp without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE public."menus" (
    "id" character varying(50) NOT NULL,
    "name" character varying(100) NOT NULL,
    "category" character varying(50) NOT NULL,
    "description" text,
    "is_active" boolean NOT NULL,
    "created_at" timestamp without time zone NOT NULL,
    "updated_at" timestamp without time zone NOT NULL
);

CREATE TABLE public."notification_user_states" (
    "id" integer DEFAULT nextval('notification_user_states_id_seq'::regclass) NOT NULL,
    "notification_id" character varying(50) NOT NULL,
    "viewer_key" character varying(100) NOT NULL,
    "is_read" boolean NOT NULL,
    "is_deleted" boolean NOT NULL,
    "updated_at" timestamp without time zone NOT NULL
);

CREATE TABLE public."notifications" (
    "id" character varying(50) NOT NULL,
    "department" character varying(50) NOT NULL,
    "title" character varying(255) NOT NULL,
    "description" character varying(1000) NOT NULL,
    "request_id" character varying(50),
    "request_type" character varying(50),
    "type" character varying(50) NOT NULL,
    "is_read" boolean NOT NULL,
    "created_at" timestamp without time zone NOT NULL,
    "updated_at" timestamp without time zone NOT NULL,
    "account_id" character varying(50)
);

CREATE TABLE public."order_items" (
    "id" integer DEFAULT nextval('order_items_id_seq'::regclass) NOT NULL,
    "order_id" character varying(50) NOT NULL,
    "menu_item_id" character varying(50),
    "item_name" character varying(150) NOT NULL,
    "quantity" integer NOT NULL,
    "unit_price" double precision NOT NULL,
    "subtotal" double precision NOT NULL,
    "notes" character varying(255),
    "created_at" timestamp without time zone NOT NULL,
    "food_item_id" character varying(50)
);

CREATE TABLE public."physical_maps" (
    "id" character varying(80) NOT NULL,
    "name" character varying(100) NOT NULL,
    "storage_path" text NOT NULL,
    "version" integer NOT NULL,
    "yaml_sha256" character varying(64) NOT NULL,
    "pgm_sha256" character varying(64) NOT NULL,
    "layout" json NOT NULL,
    "updated_at" timestamp with time zone NOT NULL
);

CREATE TABLE public."robot_maintenance_schedules" (
    "id" character varying(50) NOT NULL,
    "robot_id" character varying(50) NOT NULL,
    "title" character varying(200) NOT NULL,
    "maintenance_type" character varying(50) NOT NULL,
    "component" character varying(50) NOT NULL,
    "priority" character varying(20) NOT NULL,
    "status" character varying(30) NOT NULL,
    "scheduled_date" timestamp without time zone NOT NULL,
    "completed_date" timestamp without time zone,
    "interval_days" integer,
    "assigned_technician" character varying(100),
    "notes" text,
    "created_at" timestamp without time zone NOT NULL,
    "updated_at" timestamp without time zone NOT NULL
);

CREATE TABLE public."robot_workflows" (
    "id" character varying(50) NOT NULL,
    "name" character varying(150) NOT NULL,
    "description" text,
    "trigger_type" character varying(50) NOT NULL,
    "is_active" boolean NOT NULL,
    "steps" json NOT NULL,
    "created_at" timestamp without time zone NOT NULL,
    "updated_at" timestamp without time zone NOT NULL,
    "execution_config" json DEFAULT '{}'::json NOT NULL
);

CREATE TABLE public."robots" (
    "id" character varying(50) NOT NULL,
    "code" character varying(30) NOT NULL,
    "name" character varying(100) NOT NULL,
    "model_type" character varying(50) DEFAULT 'Differential Drive Concierge'::character varying NOT NULL,
    "status" character varying(50) DEFAULT 'IDLE'::character varying NOT NULL,
    "battery_level" integer DEFAULT 100 NOT NULL,
    "current_location" character varying(100) DEFAULT 'Main Lobby'::character varying NOT NULL,
    "is_online" boolean DEFAULT true NOT NULL,
    "ip_address" character varying(50),
    "last_heartbeat" timestamp without time zone,
    "created_at" timestamp without time zone DEFAULT now() NOT NULL,
    "updated_at" timestamp without time zone DEFAULT now() NOT NULL,
    "serial_number" character varying(80),
    "firmware_version" character varying(50),
    "notes" text
);

CREATE TABLE public."room_service_catalog_items" (
    "id" character varying(50) NOT NULL,
    "name" character varying(150) NOT NULL,
    "category" character varying(50) NOT NULL,
    "price" double precision NOT NULL,
    "unit" character varying(100),
    "prep_time" integer NOT NULL,
    "badge" character varying(50),
    "description" text,
    "image_url" character varying(500),
    "is_available" boolean NOT NULL,
    "display_order" integer NOT NULL,
    "created_at" timestamp without time zone NOT NULL,
    "updated_at" timestamp without time zone NOT NULL
);

CREATE TABLE public."room_service_orders" (
    "id" character varying(50) NOT NULL,
    "order_number" character varying(20) NOT NULL,
    "room_number" character varying(50) NOT NULL,
    "status" character varying(50) NOT NULL,
    "note" character varying(500),
    "image_url" character varying(500),
    "is_service_request" boolean NOT NULL,
    "progress" integer NOT NULL,
    "est_completion" character varying(50),
    "assigned_robot_id" character varying(50),
    "assigned_staff_name" character varying(100),
    "created_at" timestamp without time zone NOT NULL,
    "updated_at" timestamp without time zone NOT NULL,
    "room_id" character varying(50),
    "account_id" character varying(50),
    "total_amount" double precision DEFAULT '0'::double precision NOT NULL,
    "support_request_id" character varying(50),
    "priority" character varying(20) DEFAULT 'NORMAL'::character varying,
    "items" json DEFAULT '[]'::json,
    "guest_name" character varying(100),
    "guest_phone" character varying(50),
    "room_phone" character varying(50)
);

CREATE TABLE public."rooms" (
    "id" character varying(50) NOT NULL,
    "hotel_id" character varying(50) NOT NULL,
    "room_number" character varying(20) NOT NULL,
    "room_type" character varying(50) NOT NULL,
    "status" character varying(50) NOT NULL,
    "current_guest_name" character varying(100),
    "qr_code" character varying(255),
    "description" text,
    "created_at" timestamp without time zone NOT NULL,
    "updated_at" timestamp without time zone NOT NULL,
    "floor_id" character varying(50),
    "floor" character varying(50) DEFAULT 'Tầng 4'::character varying,
    "pin_code" character varying(10),
    "identity_number" character varying(50),
    "tag_code" character varying(50),
    "current_guest_phone" character varying(50),
    "room_phone" character varying(50)
);

CREATE TABLE public."schedules" (
    "id" character varying(50) NOT NULL,
    "name" character varying(150) NOT NULL,
    "description" text,
    "workflow_id" character varying(50),
    "account_id" character varying(50),
    "cron_expression" character varying(100),
    "scheduled_time" character varying(50),
    "repeat_days" character varying(100),
    "is_active" boolean NOT NULL,
    "created_at" timestamp without time zone NOT NULL,
    "updated_at" timestamp without time zone NOT NULL
);

CREATE TABLE public."service_types" (
    "id" character varying(50) NOT NULL,
    "code" character varying(30) NOT NULL,
    "name" character varying(100) NOT NULL,
    "department_id" character varying(50) NOT NULL,
    "description" text,
    "is_active" boolean DEFAULT true NOT NULL,
    "created_at" timestamp without time zone DEFAULT now() NOT NULL,
    "updated_at" timestamp without time zone DEFAULT now() NOT NULL,
    "default_priority" character varying(20) DEFAULT 'NORMAL'::character varying
);

CREATE TABLE public."simulator_layout_seeds" (
    "map_id" character varying(50) NOT NULL
);

CREATE TABLE public."support_requests" (
    "id" character varying(50) NOT NULL,
    "ticket_code" character varying(30) NOT NULL,
    "title" character varying(200) NOT NULL,
    "description" text,
    "service_type_id" character varying(50),
    "department_id" character varying(50),
    "account_id" character varying(50),
    "room_number" character varying(50),
    "guest_name" character varying(100) DEFAULT 'Hotel Guest'::character varying NOT NULL,
    "source" character varying(50) DEFAULT 'From HCRobot'::character varying NOT NULL,
    "status" character varying(50) DEFAULT 'Pending'::character varying NOT NULL,
    "assigned_staff_name" character varying(100),
    "assigned_robot_id" character varying(50),
    "created_at" timestamp without time zone DEFAULT now() NOT NULL,
    "updated_at" timestamp without time zone DEFAULT now() NOT NULL,
    "room_id" character varying(50),
    "items" json DEFAULT '[]'::json,
    "total_amount" double precision DEFAULT 0.0,
    "progress" integer DEFAULT 0,
    "est_completion" character varying(50),
    "extra_data" json DEFAULT '{}'::json,
    "priority" character varying(20) DEFAULT 'NORMAL'::character varying,
    "guest_phone" character varying(50),
    "room_phone" character varying(50)
);

CREATE TABLE public."wayfinding_images" (
    "id" character varying(36) NOT NULL,
    "content_type" character varying(32) NOT NULL,
    "content" bytea NOT NULL
);

CREATE TABLE public."wayfinding_publications" (
    "id" integer DEFAULT nextval('wayfinding_publications_id_seq'::regclass) NOT NULL,
    "revision" integer NOT NULL,
    "config" json NOT NULL
);

CREATE TABLE public."workflow_runs" (
    "id" character varying(50) NOT NULL,
    "workflow_id" character varying(50) NOT NULL,
    "name" character varying(200) NOT NULL,
    "robot_id" character varying(50) NOT NULL,
    "active_robot_id" character varying(50),
    "schedule_slot" character varying(160),
    "status" character varying(20) NOT NULL,
    "payload" json NOT NULL,
    "events" json NOT NULL,
    "current_step_index" integer NOT NULL,
    "completed_steps" integer NOT NULL,
    "round_index" integer NOT NULL,
    "total_steps" integer NOT NULL,
    "error" text,
    "owner" character varying(50),
    "heartbeat_at" timestamp without time zone,
    "created_at" timestamp without time zone NOT NULL,
    "started_at" timestamp without time zone,
    "completed_at" timestamp without time zone
);

CREATE TABLE public."zones" (
    "id" character varying(50) NOT NULL,
    "map_id" character varying(50),
    "name" character varying(100) NOT NULL,
    "type" character varying(50) NOT NULL,
    "x" double precision NOT NULL,
    "y" double precision NOT NULL,
    "width" double precision NOT NULL,
    "height" double precision NOT NULL,
    "speed_limit" double precision,
    "floor" character varying(50) NOT NULL,
    "description" text,
    "created_at" timestamp without time zone NOT NULL,
    "updated_at" timestamp without time zone NOT NULL,
    "yaw" double precision DEFAULT 0 NOT NULL,
    "vertices" json
);

-- =============================================================================
-- 4. Sequence Ownership
-- =============================================================================
ALTER SEQUENCE public."advertisement_playback_settings_id_seq" OWNED BY public."advertisement_playback_settings"."id";
ALTER SEQUENCE public."audit_logs_id_seq" OWNED BY public."audit_logs"."id";
ALTER SEQUENCE public."chat_messages_id_seq" OWNED BY public."chat_messages"."id";
ALTER SEQUENCE public."endpoint_group_members_id_seq" OWNED BY public."endpoint_group_members"."id";
ALTER SEQUENCE public."job_events_id_seq" OWNED BY public."job_events"."id";
ALTER SEQUENCE public."log_events_id_seq" OWNED BY public."log_events"."id";
ALTER SEQUENCE public."notification_user_states_id_seq" OWNED BY public."notification_user_states"."id";
ALTER SEQUENCE public."order_items_id_seq" OWNED BY public."order_items"."id";
ALTER SEQUENCE public."wayfinding_publications_id_seq" OWNED BY public."wayfinding_publications"."id";

-- =============================================================================
-- 5. Primary Keys, Unique & Check Constraints
-- =============================================================================
ALTER TABLE ONLY public."accounts" ADD CONSTRAINT "accounts_pkey" PRIMARY KEY (id);
ALTER TABLE ONLY public."advertisement_playback_settings" ADD CONSTRAINT "advertisement_playback_settings_pkey" PRIMARY KEY (id);
ALTER TABLE ONLY public."advertisements" ADD CONSTRAINT "advertisements_pkey" PRIMARY KEY (id);
ALTER TABLE ONLY public."alembic_version" ADD CONSTRAINT "alembic_version_pkc" PRIMARY KEY (version_num);
ALTER TABLE ONLY public."amenities" ADD CONSTRAINT "amenities_pkey" PRIMARY KEY (id);
ALTER TABLE ONLY public."audit_logs" ADD CONSTRAINT "audit_logs_pkey" PRIMARY KEY (id);
ALTER TABLE ONLY public."catalog_change_requests" ADD CONSTRAINT "catalog_change_requests_pkey" PRIMARY KEY (id);
ALTER TABLE ONLY public."chat_messages" ADD CONSTRAINT "chat_messages_pkey" PRIMARY KEY (id);
ALTER TABLE ONLY public."chat_sessions" ADD CONSTRAINT "chat_sessions_pkey" PRIMARY KEY (id);
ALTER TABLE ONLY public."departments" ADD CONSTRAINT "departments_pkey" PRIMARY KEY (id);
ALTER TABLE ONLY public."dialogue_scenarios" ADD CONSTRAINT "dialogue_scenarios_pkey" PRIMARY KEY (id);
ALTER TABLE ONLY public."endpoint_group_members" ADD CONSTRAINT "endpoint_group_members_pkey" PRIMARY KEY (id);
ALTER TABLE ONLY public."endpoint_groups" ADD CONSTRAINT "endpoint_groups_pkey" PRIMARY KEY (id);
ALTER TABLE ONLY public."endpoints" ADD CONSTRAINT "endpoints_pkey" PRIMARY KEY (id);
ALTER TABLE ONLY public."events" ADD CONSTRAINT "events_pkey" PRIMARY KEY (id);
ALTER TABLE ONLY public."feedbacks" ADD CONSTRAINT "feedbacks_pkey" PRIMARY KEY (id);
ALTER TABLE ONLY public."floors" ADD CONSTRAINT "floors_pkey" PRIMARY KEY (id);
ALTER TABLE ONLY public."food_items" ADD CONSTRAINT "food_items_pkey" PRIMARY KEY (id);
ALTER TABLE ONLY public."guest_map_layouts" ADD CONSTRAINT "guest_map_layouts_pkey" PRIMARY KEY (floor_id);
ALTER TABLE ONLY public."guest_nav_layouts" ADD CONSTRAINT "guest_nav_layouts_pkey" PRIMARY KEY (map_id);
ALTER TABLE ONLY public."guest_service_options" ADD CONSTRAINT "guest_service_options_pkey" PRIMARY KEY (id);
ALTER TABLE ONLY public."hotels" ADD CONSTRAINT "hotels_pkey" PRIMARY KEY (id);
ALTER TABLE ONLY public."human_support_sessions" ADD CONSTRAINT "human_support_sessions_pkey" PRIMARY KEY (id);
ALTER TABLE ONLY public."job_events" ADD CONSTRAINT "job_events_pkey" PRIMARY KEY (id);
ALTER TABLE ONLY public."job_steps" ADD CONSTRAINT "job_steps_pkey" PRIMARY KEY (id);
ALTER TABLE ONLY public."jobs" ADD CONSTRAINT "jobs_pkey" PRIMARY KEY (id);
ALTER TABLE ONLY public."log_events" ADD CONSTRAINT "log_events_pkey" PRIMARY KEY (id);
ALTER TABLE ONLY public."maintenance_catalog_items" ADD CONSTRAINT "maintenance_catalog_items_pkey" PRIMARY KEY (id);
ALTER TABLE ONLY public."management_directives" ADD CONSTRAINT "management_directives_pkey" PRIMARY KEY (id);
ALTER TABLE ONLY public."menu_items" ADD CONSTRAINT "menu_items_new_pkey" PRIMARY KEY (id);
ALTER TABLE ONLY public."menus" ADD CONSTRAINT "menus_pkey" PRIMARY KEY (id);
ALTER TABLE ONLY public."notification_user_states" ADD CONSTRAINT "notification_user_states_pkey" PRIMARY KEY (id);
ALTER TABLE ONLY public."notifications" ADD CONSTRAINT "notifications_pkey" PRIMARY KEY (id);
ALTER TABLE ONLY public."order_items" ADD CONSTRAINT "order_items_pkey" PRIMARY KEY (id);
ALTER TABLE ONLY public."physical_maps" ADD CONSTRAINT "physical_maps_pkey" PRIMARY KEY (id);
ALTER TABLE ONLY public."robot_maintenance_schedules" ADD CONSTRAINT "robot_maintenance_schedules_pkey" PRIMARY KEY (id);
ALTER TABLE ONLY public."robot_workflows" ADD CONSTRAINT "robot_workflows_pkey" PRIMARY KEY (id);
ALTER TABLE ONLY public."robots" ADD CONSTRAINT "robots_pkey" PRIMARY KEY (id);
ALTER TABLE ONLY public."room_service_catalog_items" ADD CONSTRAINT "room_service_catalog_items_pkey" PRIMARY KEY (id);
ALTER TABLE ONLY public."room_service_orders" ADD CONSTRAINT "room_service_orders_pkey" PRIMARY KEY (id);
ALTER TABLE ONLY public."rooms" ADD CONSTRAINT "rooms_pkey" PRIMARY KEY (id);
ALTER TABLE ONLY public."schedules" ADD CONSTRAINT "schedules_pkey" PRIMARY KEY (id);
ALTER TABLE ONLY public."service_types" ADD CONSTRAINT "service_types_pkey" PRIMARY KEY (id);
ALTER TABLE ONLY public."simulator_layout_seeds" ADD CONSTRAINT "simulator_layout_seeds_pkey" PRIMARY KEY (map_id);
ALTER TABLE ONLY public."support_requests" ADD CONSTRAINT "support_requests_pkey" PRIMARY KEY (id);
ALTER TABLE ONLY public."wayfinding_images" ADD CONSTRAINT "wayfinding_images_pkey" PRIMARY KEY (id);
ALTER TABLE ONLY public."wayfinding_publications" ADD CONSTRAINT "wayfinding_publications_pkey" PRIMARY KEY (id);
ALTER TABLE ONLY public."workflow_runs" ADD CONSTRAINT "workflow_runs_pkey" PRIMARY KEY (id);
ALTER TABLE ONLY public."zones" ADD CONSTRAINT "zones_pkey" PRIMARY KEY (id);
ALTER TABLE ONLY public."notification_user_states" ADD CONSTRAINT "uq_notification_viewer_state" UNIQUE (notification_id, viewer_key);
ALTER TABLE ONLY public."workflow_runs" ADD CONSTRAINT "workflow_runs_active_robot_id_key" UNIQUE (active_robot_id);
ALTER TABLE ONLY public."workflow_runs" ADD CONSTRAINT "workflow_runs_schedule_slot_key" UNIQUE (schedule_slot);

-- =============================================================================
-- 6. Indexes
-- =============================================================================
CREATE UNIQUE INDEX ix_accounts_code ON public.accounts USING btree (code);
CREATE INDEX ix_accounts_department_id ON public.accounts USING btree (department_id);
CREATE UNIQUE INDEX ix_accounts_username ON public.accounts USING btree (username);
CREATE INDEX ix_amenities_floor_id ON public.amenities USING btree (floor_id);
CREATE INDEX ix_amenities_hotel_id ON public.amenities USING btree (hotel_id);
CREATE INDEX idx_audit_actor_timestamp ON public.audit_logs USING btree (actor_id, "timestamp");
CREATE INDEX idx_audit_resource_timestamp ON public.audit_logs USING btree (resource_type, resource_id, "timestamp");
CREATE INDEX ix_audit_logs_account_id ON public.audit_logs USING btree (account_id);
CREATE INDEX ix_audit_logs_action ON public.audit_logs USING btree (action);
CREATE INDEX ix_audit_logs_actor_id ON public.audit_logs USING btree (actor_id);
CREATE INDEX ix_audit_logs_actor_type ON public.audit_logs USING btree (actor_type);
CREATE INDEX ix_audit_logs_correlation_id ON public.audit_logs USING btree (correlation_id);
CREATE INDEX ix_audit_logs_id ON public.audit_logs USING btree (id);
CREATE INDEX ix_audit_logs_resource_id ON public.audit_logs USING btree (resource_id);
CREATE INDEX ix_audit_logs_resource_type ON public.audit_logs USING btree (resource_type);
CREATE INDEX ix_audit_logs_timestamp ON public.audit_logs USING btree ("timestamp");
CREATE INDEX ix_catalog_change_requests_catalog ON public.catalog_change_requests USING btree (catalog);
CREATE INDEX ix_catalog_change_requests_department_id ON public.catalog_change_requests USING btree (department_id);
CREATE INDEX ix_catalog_change_requests_requester_id ON public.catalog_change_requests USING btree (requester_id);
CREATE INDEX ix_catalog_change_requests_status ON public.catalog_change_requests USING btree (status);
CREATE INDEX ix_catalog_change_requests_target_id ON public.catalog_change_requests USING btree (target_id);
CREATE INDEX ix_chat_messages_session_id ON public.chat_messages USING btree (session_id);
CREATE INDEX ix_chat_sessions_room_number ON public.chat_sessions USING btree (room_number);
CREATE UNIQUE INDEX ix_departments_code ON public.departments USING btree (code);
CREATE INDEX ix_endpoint_group_members_endpoint_group_id ON public.endpoint_group_members USING btree (endpoint_group_id);
CREATE INDEX ix_endpoint_group_members_endpoint_id ON public.endpoint_group_members USING btree (endpoint_id);
CREATE INDEX ix_endpoints_map_id ON public.endpoints USING btree (map_id);
CREATE INDEX ix_events_hotel_id ON public.events USING btree (hotel_id);
CREATE INDEX ix_feedbacks_account_id ON public.feedbacks USING btree (account_id);
CREATE INDEX ix_feedbacks_chat_session_id ON public.feedbacks USING btree (chat_session_id);
CREATE INDEX ix_floors_floor_number ON public.floors USING btree (floor_number);
CREATE INDEX ix_floors_hotel_id ON public.floors USING btree (hotel_id);
CREATE INDEX ix_food_items_category ON public.food_items USING btree (category);
CREATE INDEX ix_food_items_name ON public.food_items USING btree (name);
CREATE INDEX ix_guest_service_options_catalog ON public.guest_service_options USING btree (catalog);
CREATE UNIQUE INDEX ix_human_support_sessions_session_code ON public.human_support_sessions USING btree (session_code);
CREATE INDEX ix_job_events_event_type ON public.job_events USING btree (event_type);
CREATE INDEX ix_job_events_job_id ON public.job_events USING btree (job_id);
CREATE INDEX ix_job_steps_job_id ON public.job_steps USING btree (job_id);
CREATE INDEX ix_jobs_chat_session_id ON public.jobs USING btree (chat_session_id);
CREATE UNIQUE INDEX ix_jobs_job_code ON public.jobs USING btree (job_code);
CREATE INDEX ix_jobs_robot_id ON public.jobs USING btree (robot_id);
CREATE INDEX ix_jobs_workflow_id ON public.jobs USING btree (workflow_id);
CREATE INDEX idx_log_account_timestamp ON public.log_events USING btree (account_id, "timestamp");
CREATE INDEX idx_log_category_timestamp ON public.log_events USING btree (category, "timestamp");
CREATE INDEX idx_log_correlation_timestamp ON public.log_events USING btree (correlation_id, "timestamp");
CREATE INDEX idx_log_level_timestamp ON public.log_events USING btree (level, "timestamp");
CREATE INDEX idx_log_robot_timestamp ON public.log_events USING btree (robot_id, "timestamp");
CREATE INDEX idx_log_service_request_timestamp ON public.log_events USING btree (service_request_id, "timestamp");
CREATE INDEX ix_log_events_account_id ON public.log_events USING btree (account_id);
CREATE INDEX ix_log_events_actor_id ON public.log_events USING btree (actor_id);
CREATE INDEX ix_log_events_actor_type ON public.log_events USING btree (actor_type);
CREATE INDEX ix_log_events_category ON public.log_events USING btree (category);
CREATE INDEX ix_log_events_conversation_id ON public.log_events USING btree (conversation_id);
CREATE INDEX ix_log_events_correlation_id ON public.log_events USING btree (correlation_id);
CREATE INDEX ix_log_events_event_type ON public.log_events USING btree (event_type);
CREATE INDEX ix_log_events_guest_id ON public.log_events USING btree (guest_id);
CREATE INDEX ix_log_events_id ON public.log_events USING btree (id);
CREATE INDEX ix_log_events_level ON public.log_events USING btree (level);
CREATE INDEX ix_log_events_module ON public.log_events USING btree (module);
CREATE INDEX ix_log_events_robot_id ON public.log_events USING btree (robot_id);
CREATE INDEX ix_log_events_service_request_id ON public.log_events USING btree (service_request_id);
CREATE INDEX ix_log_events_timestamp ON public.log_events USING btree ("timestamp");
CREATE INDEX ix_maintenance_catalog_items_category ON public.maintenance_catalog_items USING btree (category);
CREATE INDEX ix_maintenance_catalog_items_name_en ON public.maintenance_catalog_items USING btree (name_en);
CREATE INDEX ix_maintenance_catalog_items_name_vi ON public.maintenance_catalog_items USING btree (name_vi);
CREATE INDEX ix_management_directives_assigned_account_id ON public.management_directives USING btree (assigned_account_id);
CREATE UNIQUE INDEX ix_management_directives_code ON public.management_directives USING btree (code);
CREATE INDEX ix_management_directives_created_by_account_id ON public.management_directives USING btree (created_by_account_id);
CREATE INDEX ix_menu_items_food_item_id ON public.menu_items USING btree (food_item_id);
CREATE INDEX ix_menu_items_menu_id ON public.menu_items USING btree (menu_id);
CREATE INDEX ix_notification_user_states_notification_id ON public.notification_user_states USING btree (notification_id);
CREATE INDEX ix_notification_user_states_viewer_key ON public.notification_user_states USING btree (viewer_key);
CREATE INDEX ix_notifications_account_id ON public.notifications USING btree (account_id);
CREATE INDEX ix_notifications_department ON public.notifications USING btree (department);
CREATE INDEX ix_order_items_food_item_id ON public.order_items USING btree (food_item_id);
CREATE INDEX ix_order_items_menu_item_id ON public.order_items USING btree (menu_item_id);
CREATE INDEX ix_order_items_order_id ON public.order_items USING btree (order_id);
CREATE INDEX ix_robot_maintenance_schedules_robot_id ON public.robot_maintenance_schedules USING btree (robot_id);
CREATE INDEX ix_robot_maintenance_schedules_scheduled_date ON public.robot_maintenance_schedules USING btree (scheduled_date);
CREATE INDEX ix_robot_maintenance_schedules_status ON public.robot_maintenance_schedules USING btree (status);
CREATE UNIQUE INDEX ix_robots_code ON public.robots USING btree (code);
CREATE INDEX ix_room_service_catalog_items_category ON public.room_service_catalog_items USING btree (category);
CREATE INDEX ix_room_service_catalog_items_name ON public.room_service_catalog_items USING btree (name);
CREATE INDEX ix_room_service_orders_account_id ON public.room_service_orders USING btree (account_id);
CREATE INDEX ix_room_service_orders_assigned_robot_id ON public.room_service_orders USING btree (assigned_robot_id);
CREATE UNIQUE INDEX ix_room_service_orders_order_number ON public.room_service_orders USING btree (order_number);
CREATE INDEX ix_room_service_orders_room_id ON public.room_service_orders USING btree (room_id);
CREATE INDEX ix_rso_support_request_id ON public.room_service_orders USING btree (support_request_id);
CREATE INDEX ix_rooms_floor_id ON public.rooms USING btree (floor_id);
CREATE INDEX ix_rooms_hotel_id ON public.rooms USING btree (hotel_id);
CREATE UNIQUE INDEX ix_rooms_room_number ON public.rooms USING btree (room_number);
CREATE INDEX ix_rooms_tag_code ON public.rooms USING btree (tag_code);
CREATE INDEX ix_schedules_account_id ON public.schedules USING btree (account_id);
CREATE INDEX ix_schedules_workflow_id ON public.schedules USING btree (workflow_id);
CREATE UNIQUE INDEX ix_service_types_code ON public.service_types USING btree (code);
CREATE INDEX ix_service_types_department_id ON public.service_types USING btree (department_id);
CREATE INDEX ix_support_requests_account_id ON public.support_requests USING btree (account_id);
CREATE INDEX ix_support_requests_assigned_robot_id ON public.support_requests USING btree (assigned_robot_id);
CREATE INDEX ix_support_requests_department_id ON public.support_requests USING btree (department_id);
CREATE INDEX ix_support_requests_room_id ON public.support_requests USING btree (room_id);
CREATE INDEX ix_support_requests_room_number ON public.support_requests USING btree (room_number);
CREATE INDEX ix_support_requests_service_type_id ON public.support_requests USING btree (service_type_id);
CREATE UNIQUE INDEX ix_support_requests_ticket_code ON public.support_requests USING btree (ticket_code);
CREATE INDEX ix_workflow_runs_status ON public.workflow_runs USING btree (status);
CREATE INDEX ix_workflow_runs_workflow_id ON public.workflow_runs USING btree (workflow_id);
CREATE INDEX ix_zones_map_id ON public.zones USING btree (map_id);

-- =============================================================================
-- 7. Foreign Key Constraints
-- =============================================================================
ALTER TABLE ONLY public."accounts" ADD CONSTRAINT "fk_accounts_department_id" FOREIGN KEY (department_id) REFERENCES departments(id) ON DELETE SET NULL;
ALTER TABLE ONLY public."amenities" ADD CONSTRAINT "amenities_floor_id_fkey" FOREIGN KEY (floor_id) REFERENCES floors(id) ON DELETE SET NULL;
ALTER TABLE ONLY public."amenities" ADD CONSTRAINT "amenities_hotel_id_fkey" FOREIGN KEY (hotel_id) REFERENCES hotels(id) ON DELETE CASCADE;
ALTER TABLE ONLY public."audit_logs" ADD CONSTRAINT "fk_audit_logs_account_id" FOREIGN KEY (account_id) REFERENCES accounts(id) ON DELETE SET NULL;
ALTER TABLE ONLY public."chat_messages" ADD CONSTRAINT "chat_messages_session_id_fkey" FOREIGN KEY (session_id) REFERENCES chat_sessions(id) ON DELETE CASCADE;
ALTER TABLE ONLY public."chat_sessions" ADD CONSTRAINT "chat_sessions_account_id_fkey" FOREIGN KEY (account_id) REFERENCES accounts(id) ON DELETE SET NULL;
ALTER TABLE ONLY public."endpoint_group_members" ADD CONSTRAINT "endpoint_group_members_endpoint_group_id_fkey" FOREIGN KEY (endpoint_group_id) REFERENCES endpoint_groups(id) ON DELETE CASCADE;
ALTER TABLE ONLY public."endpoint_group_members" ADD CONSTRAINT "endpoint_group_members_endpoint_id_fkey" FOREIGN KEY (endpoint_id) REFERENCES endpoints(id) ON DELETE CASCADE;
ALTER TABLE ONLY public."events" ADD CONSTRAINT "events_hotel_id_fkey" FOREIGN KEY (hotel_id) REFERENCES hotels(id) ON DELETE CASCADE;
ALTER TABLE ONLY public."feedbacks" ADD CONSTRAINT "feedbacks_account_id_fkey" FOREIGN KEY (account_id) REFERENCES accounts(id) ON DELETE SET NULL;
ALTER TABLE ONLY public."feedbacks" ADD CONSTRAINT "feedbacks_chat_session_id_fkey" FOREIGN KEY (chat_session_id) REFERENCES chat_sessions(id) ON DELETE SET NULL;
ALTER TABLE ONLY public."floors" ADD CONSTRAINT "floors_hotel_id_fkey" FOREIGN KEY (hotel_id) REFERENCES hotels(id) ON DELETE CASCADE;
ALTER TABLE ONLY public."human_support_sessions" ADD CONSTRAINT "human_support_sessions_account_id_fkey" FOREIGN KEY (account_id) REFERENCES accounts(id) ON DELETE SET NULL;
ALTER TABLE ONLY public."human_support_sessions" ADD CONSTRAINT "human_support_sessions_chat_session_id_fkey" FOREIGN KEY (chat_session_id) REFERENCES chat_sessions(id) ON DELETE SET NULL;
ALTER TABLE ONLY public."job_events" ADD CONSTRAINT "job_events_job_id_fkey" FOREIGN KEY (job_id) REFERENCES jobs(id) ON DELETE CASCADE;
ALTER TABLE ONLY public."job_steps" ADD CONSTRAINT "job_steps_job_id_fkey" FOREIGN KEY (job_id) REFERENCES jobs(id) ON DELETE CASCADE;
ALTER TABLE ONLY public."jobs" ADD CONSTRAINT "jobs_account_id_fkey" FOREIGN KEY (account_id) REFERENCES accounts(id) ON DELETE SET NULL;
ALTER TABLE ONLY public."jobs" ADD CONSTRAINT "jobs_chat_session_id_fkey" FOREIGN KEY (chat_session_id) REFERENCES chat_sessions(id) ON DELETE SET NULL;
ALTER TABLE ONLY public."jobs" ADD CONSTRAINT "jobs_robot_id_fkey" FOREIGN KEY (robot_id) REFERENCES robots(id) ON DELETE SET NULL;
ALTER TABLE ONLY public."jobs" ADD CONSTRAINT "jobs_schedule_id_fkey" FOREIGN KEY (schedule_id) REFERENCES schedules(id) ON DELETE SET NULL;
ALTER TABLE ONLY public."jobs" ADD CONSTRAINT "jobs_workflow_id_fkey" FOREIGN KEY (workflow_id) REFERENCES robot_workflows(id) ON DELETE SET NULL;
ALTER TABLE ONLY public."log_events" ADD CONSTRAINT "fk_log_events_account_id" FOREIGN KEY (account_id) REFERENCES accounts(id) ON DELETE SET NULL;
ALTER TABLE ONLY public."log_events" ADD CONSTRAINT "fk_log_events_robot_id" FOREIGN KEY (robot_id) REFERENCES robots(id) ON DELETE SET NULL;
ALTER TABLE ONLY public."log_events" ADD CONSTRAINT "log_events_job_id_fkey" FOREIGN KEY (job_id) REFERENCES jobs(id) ON DELETE SET NULL;
ALTER TABLE ONLY public."management_directives" ADD CONSTRAINT "fk_management_directives_assigned_account_id" FOREIGN KEY (assigned_account_id) REFERENCES accounts(id) ON DELETE SET NULL;
ALTER TABLE ONLY public."management_directives" ADD CONSTRAINT "fk_management_directives_created_by_account_id" FOREIGN KEY (created_by_account_id) REFERENCES accounts(id) ON DELETE SET NULL;
ALTER TABLE ONLY public."management_directives" ADD CONSTRAINT "management_directives_account_id_fkey" FOREIGN KEY (account_id) REFERENCES accounts(id) ON DELETE SET NULL;
ALTER TABLE ONLY public."menu_items" ADD CONSTRAINT "menu_items_new_food_item_id_fkey" FOREIGN KEY (food_item_id) REFERENCES food_items(id) ON DELETE CASCADE;
ALTER TABLE ONLY public."menu_items" ADD CONSTRAINT "menu_items_new_menu_id_fkey" FOREIGN KEY (menu_id) REFERENCES menus(id) ON DELETE CASCADE;
ALTER TABLE ONLY public."notification_user_states" ADD CONSTRAINT "notification_user_states_notification_id_fkey" FOREIGN KEY (notification_id) REFERENCES notifications(id) ON DELETE CASCADE;
ALTER TABLE ONLY public."notifications" ADD CONSTRAINT "fk_notifications_account_id" FOREIGN KEY (account_id) REFERENCES accounts(id) ON DELETE CASCADE;
ALTER TABLE ONLY public."order_items" ADD CONSTRAINT "fk_order_items_food_item_id" FOREIGN KEY (food_item_id) REFERENCES food_items(id) ON DELETE SET NULL;
ALTER TABLE ONLY public."order_items" ADD CONSTRAINT "order_items_menu_item_id_fkey" FOREIGN KEY (menu_item_id) REFERENCES menu_items(id) ON DELETE SET NULL;
ALTER TABLE ONLY public."order_items" ADD CONSTRAINT "order_items_order_id_fkey" FOREIGN KEY (order_id) REFERENCES room_service_orders(id) ON DELETE CASCADE;
ALTER TABLE ONLY public."robot_maintenance_schedules" ADD CONSTRAINT "robot_maintenance_schedules_robot_id_fkey" FOREIGN KEY (robot_id) REFERENCES robots(id) ON DELETE CASCADE;
ALTER TABLE ONLY public."room_service_orders" ADD CONSTRAINT "fk_room_service_orders_account_id" FOREIGN KEY (account_id) REFERENCES accounts(id) ON DELETE SET NULL;
ALTER TABLE ONLY public."room_service_orders" ADD CONSTRAINT "fk_room_service_orders_assigned_robot_id" FOREIGN KEY (assigned_robot_id) REFERENCES robots(id) ON DELETE SET NULL;
ALTER TABLE ONLY public."room_service_orders" ADD CONSTRAINT "fk_room_service_orders_room_id" FOREIGN KEY (room_id) REFERENCES rooms(id) ON DELETE SET NULL;
ALTER TABLE ONLY public."room_service_orders" ADD CONSTRAINT "fk_room_service_orders_support_request_id" FOREIGN KEY (support_request_id) REFERENCES support_requests(id) ON DELETE SET NULL;
ALTER TABLE ONLY public."rooms" ADD CONSTRAINT "fk_rooms_floor_id" FOREIGN KEY (floor_id) REFERENCES floors(id) ON DELETE SET NULL;
ALTER TABLE ONLY public."rooms" ADD CONSTRAINT "rooms_hotel_id_fkey" FOREIGN KEY (hotel_id) REFERENCES hotels(id) ON DELETE CASCADE;
ALTER TABLE ONLY public."schedules" ADD CONSTRAINT "schedules_account_id_fkey" FOREIGN KEY (account_id) REFERENCES accounts(id) ON DELETE SET NULL;
ALTER TABLE ONLY public."schedules" ADD CONSTRAINT "schedules_workflow_id_fkey" FOREIGN KEY (workflow_id) REFERENCES robot_workflows(id) ON DELETE SET NULL;
ALTER TABLE ONLY public."service_types" ADD CONSTRAINT "service_types_department_id_fkey" FOREIGN KEY (department_id) REFERENCES departments(id) ON DELETE CASCADE;
ALTER TABLE ONLY public."support_requests" ADD CONSTRAINT "fk_support_requests_assigned_robot_id" FOREIGN KEY (assigned_robot_id) REFERENCES robots(id) ON DELETE SET NULL;
ALTER TABLE ONLY public."support_requests" ADD CONSTRAINT "fk_support_requests_room_id" FOREIGN KEY (room_id) REFERENCES rooms(id) ON DELETE SET NULL;
ALTER TABLE ONLY public."support_requests" ADD CONSTRAINT "support_requests_account_id_fkey" FOREIGN KEY (account_id) REFERENCES accounts(id) ON DELETE SET NULL;
ALTER TABLE ONLY public."support_requests" ADD CONSTRAINT "support_requests_department_id_fkey" FOREIGN KEY (department_id) REFERENCES departments(id) ON DELETE SET NULL;
ALTER TABLE ONLY public."support_requests" ADD CONSTRAINT "support_requests_service_type_id_fkey" FOREIGN KEY (service_type_id) REFERENCES service_types(id) ON DELETE SET NULL;

-- =============================================================================
-- 8. Row Level Security
-- =============================================================================
ALTER TABLE public."physical_maps" ENABLE ROW LEVEL SECURITY;
