create role supabase_admin login createrole createdb replication bypassrls;
create role supabase_auth_admin login noinherit createrole password 'local-auth-role-only';
grant create on database postgres to supabase_auth_admin;
create schema auth authorization supabase_auth_admin;
alter role supabase_auth_admin set search_path to auth;
