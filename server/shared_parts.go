package main

import (
	"context"
	"encoding/hex"
	"net/http"
	"strconv"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
	"github.com/minio/minio-go/v7"
)

// Both adapters have private object PUT capability. Native Kodo multipart
// sessions retain their native authorization for the final object.
func stagingStore(s storage) (s3, bool) {
	switch v := s.(type) {
	case s3:
		return v, true
	case *kodo:
		return v.s3, true
	}
	return s3{}, false
}

func chunkKey(key string, number int) string { return key + "/chunks/" + strconv.Itoa(number) }

// The row lock held by upload serializes sealing, cancellation and completion.
func sharePart(c context.Context, tx pgx.Tx, target storage, id, key, uid string, n int, size int64, digest string, seal bool) (any, error) {
	raw, err := hex.DecodeString(digest)
	if err != nil || len(raw) != 32 {
		return nil, bad("分片摘要无效")
	}
	s, ok := stagingStore(target)
	if !ok {
		return nil, bad("当前存储不支持共享分片")
	}
	path := chunkKey(key, n)
	var sealed, direct bool
	err = tx.QueryRow(c, `insert into shared_parts(asset,n,digest) values($1,$2,$3)
 on conflict(asset,n) do update set digest=excluded.digest where shared_parts.digest=excluded.digest returning sealed,direct`, id, n, digest).Scan(&sealed, &direct)
	if err == pgx.ErrNoRows {
		return nil, bad("续传文件内容已改变，请重新选择原文件")
	}
	if err != nil {
		return nil, err
	}
	if sealed && direct {
		dst, err := target.part(c, key, uid, n)
		return map[string]any{"finalPart": dst}, err
	}
	if sealed {
		return map[string]bool{"sealed": true}, nil
	}
	if !seal {
		u, err := s.c.PresignedPutObject(c, s.bucket, path, 15*time.Minute)
		if err != nil {
			return nil, err
		}
		return destination{URL: u.String()}, nil
	}
	length, err := s.size(c, path)
	if err != nil {
		return nil, err
	}
	if length != min(partSize, size-int64(n-1)*partSize) {
		return nil, bad("分片长度不符")
	}
	if _, native := target.(*kodo); native {
		direct = true
	} else {
		_, err = s.c.CopyObjectPart(c, s.bucket, path, s.bucket, key, uid, n, 0, -1, nil)
		if err != nil {
			switch minio.ToErrorResponse(err).Code {
			case "NotImplemented", "MethodNotAllowed", "UnsupportedOperation":
				direct = true
			default:
				return nil, err
			}
		}
	}
	_, err = tx.Exec(c, "update shared_parts set sealed=true,direct=$3 where asset=$1 and n=$2", id, n, direct)
	if err != nil {
		return nil, err
	}
	if direct {
		dst, err := target.part(c, key, uid, n)
		return map[string]any{"finalPart": dst}, err
	}
	return true, err
}

// A late reader switches to byte ranges on the immutable original after completion.
func (a *app) readChunk(w http.ResponseWriter, r *http.Request, u identity) error {
	n, err := strconv.Atoi(chi.URLParam(r, "n"))
	if err != nil || n < 1 {
		return bad("分片编号无效")
	}
	var store, key, hash string
	var size int64
	var ready, sealed bool
	err = a.db.QueryRow(r.Context(), `select a.store,a.object_key,a.bytes,a.ready,coalesce(p.sealed,false),coalesce(p.digest,'')
 from assets a left join shared_parts p on p.asset=a.id and p.n=$3
 where a.room=$1 and a.id=$2 and a.shared_upload`, u.room, chi.URLParam(r, "id"), n).Scan(&store, &key, &size, &ready, &sealed, &hash)
	if err == pgx.ErrNoRows {
		return fault{404, "此房间没有该共享上传"}
	}
	if err != nil {
		return err
	}
	if int64(n) > (size+partSize-1)/partSize {
		return bad("分片越界")
	}
	w.Header().Set("Cache-Control", "no-store")
	if !ready && !sealed {
		return respond(w, map[string]bool{"waiting": true})
	}
	offset := int64(n-1) * partSize
	length := min(partSize, size-offset)
	if !ready {
		key = chunkKey(key, n)
	}
	s := a.stores[store]
	if s == nil {
		return fault{503, "存储暂不可用"}
	}
	url, err := s.readURL(r.Context(), key)
	if err != nil {
		return err
	}
	return respond(w, map[string]any{"url": url, "total": size, "bytes": length, "start": offset, "range": ready, "digest": hash})
}
