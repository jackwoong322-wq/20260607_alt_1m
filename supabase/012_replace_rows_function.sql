-- 012_replace_rows_function.sql
-- 목적: 파이프라인(021, 031, 032, 034)이 테이블 내용을 한 트랜잭션에서 교체하는 함수
-- 실행: Supabase SQL Editor 에서 한 번 실행한다. 다시 실행해도 된다.
-- 호출: lib/common/supabase_sync.py (POST /rest/v1/rpc/replace_rows)
--
-- 같은 테이블을 동시에 교체하면 뒤에 온 실행은 앞 실행이 끝날 때까지 기다린다.
-- 도중에 실패하면 전부 되돌려 이전 행이 그대로 남는다. 교체 중에도 조회는 이전 행을 본다.

BEGIN;

CREATE OR REPLACE FUNCTION public.replace_rows(p_table text, p_rows jsonb, p_scope jsonb DEFAULT '{}'::jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
SET statement_timeout = '120s'
AS $$
DECLARE
    v_where    text := 'true';
    v_columns  text;
    v_keys     text[];
    v_expected bigint;
    v_deleted  bigint;
    v_inserted bigint;
    v_actual   bigint;
BEGIN
    IF p_table IS NULL OR p_table NOT IN (
        'alt_cycle_data', 'alt_cycle_summary', 'coin_analysis_results',
        'coin_prediction_paths', 'coin_prediction_peaks', 'coin_sub_boxes'
    ) THEN
        RAISE EXCEPTION 'replace_rows: 허용하지 않는 테이블 %', p_table;
    END IF;
    IF p_rows IS NULL OR jsonb_typeof(p_rows) <> 'array' THEN
        RAISE EXCEPTION 'replace_rows: p_rows 는 배열이어야 합니다';
    END IF;
    IF p_scope IS NULL OR jsonb_typeof(p_scope) <> 'object' THEN
        RAISE EXCEPTION 'replace_rows: p_scope 는 객체여야 합니다';
    END IF;

    SELECT coalesce(string_agg(format('%I = %L', key, value), ' AND '), 'true')
      INTO v_where
      FROM jsonb_each_text(p_scope);
    v_expected := jsonb_array_length(p_rows);

    -- 조회는 허용하고 다른 쓰기는 이 트랜잭션이 끝날 때까지 기다리게 한다.
    EXECUTE format('LOCK TABLE public.%I IN SHARE ROW EXCLUSIVE MODE', p_table);

    EXECUTE format('DELETE FROM public.%I WHERE %s', p_table, v_where);
    GET DIAGNOSTICS v_deleted = ROW_COUNT;

    v_inserted := 0;
    IF v_expected > 0 THEN
        SELECT array_agg(k ORDER BY k), string_agg(format('%I', k), ', ' ORDER BY k)
          INTO v_keys, v_columns
          FROM jsonb_object_keys(p_rows -> 0) AS k;
        -- 컬럼 구성이 다르면 빠진 값이 조용히 null 이 되므로 거부한다.
        IF EXISTS (
            SELECT 1 FROM jsonb_array_elements(p_rows) AS r
             WHERE (SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys(r) AS k) IS DISTINCT FROM v_keys
        ) THEN
            RAISE EXCEPTION 'replace_rows: % 행의 컬럼 구성이 서로 다릅니다', p_table;
        END IF;
        -- 보내지 않은 컬럼(id, created_at)은 테이블 기본값을 쓴다.
        EXECUTE format(
            'INSERT INTO public.%1$I (%2$s) SELECT %2$s FROM jsonb_populate_recordset(NULL::public.%1$I, $1)',
            p_table, v_columns
        ) USING p_rows;
        GET DIAGNOSTICS v_inserted = ROW_COUNT;
    END IF;

    -- 범위 밖의 행이 섞였거나 RLS 등으로 삭제가 무시되면 되돌린다.
    EXECUTE format('SELECT count(*) FROM public.%I WHERE %s', p_table, v_where) INTO v_actual;
    IF v_inserted <> v_expected OR v_actual <> v_expected THEN
        RAISE EXCEPTION 'replace_rows: % 검증 실패 (기대 %행, 삽입 %행, 범위 안 %행)',
            p_table, v_expected, v_inserted, v_actual;
    END IF;

    RETURN jsonb_build_object('inserted', v_inserted, 'deleted', v_deleted);
END;
$$;

-- 새 함수는 누구나 실행할 수 있으므로 비밀 키(service_role)만 남긴다.
REVOKE ALL ON FUNCTION public.replace_rows(text, jsonb, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.replace_rows(text, jsonb, jsonb) TO service_role;

-- PostgREST 가 새 함수를 바로 찾도록 한다.
NOTIFY pgrst, 'reload schema';

COMMIT;
