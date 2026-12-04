/* ra.c - RetroAchievements for Lufia II Dual: rcheevos' rc_client wired to the built-in bsnes core.
 * Softcore only (the app has save states). HTTP is done in Java (Native.raResponse delivers the answers); events and state are
 * polled by Java/JS as JSON, so nothing here calls up into the UI. All rc_client calls sit behind one recursive mutex because
 * server answers arrive on HTTP threads while frames run on the emu thread. */
#include <jni.h>
#include <pthread.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include "l2core.h"
#include "rcheevos/include/rc_client.h"
#include "rcheevos/include/rc_consoles.h"
#include "rcheevos/include/rc_api_request.h"

#define J(name) Java_com_zureviews_lufia2dual_Native_##name
#define EXPORT __attribute__((visibility("default")))

static pthread_mutex_t mu;
static rc_client_t *cl;
static JavaVM *jvm; static jclass ncls; static jmethodID m_http;

/* pending HTTP requests */
#define NREQ 32
static struct { int used; rc_client_server_callback_t cb; void *ud; } req[NREQ];
static int req_next = 1;

/* state shown to the page */
static int login_st;                 /* 0 out, 1 working, 2 in */
static char login_err[200], game_err[200], token[128], uname[64], dname[64];
static int game_st;                  /* 0 none, 1 loading, 2 loaded, 3 failed */
static char want_path[600]; static int want_load;
static uint8_t *want_rom; static size_t want_rom_n;
#define NEV 24
static char evq[NEV][420]; static int ev_h, ev_t;

static void ev_push(const char *s) { snprintf(evq[ev_t % NEV], sizeof evq[0], "%s", s); ev_t++; if (ev_t - ev_h > NEV) ev_h = ev_t - NEV; }

static size_t jesc(char *o, size_t cap, const char *s) {       /* JSON string body, escaped */
  size_t n = 0; if (!s) s = "";
  for (; *s && n + 7 < cap; s++) {
    unsigned char c = (unsigned char)*s;
    if (c == '"' || c == '\\') { o[n++] = '\\'; o[n++] = c; }
    else if (c < 0x20) { n += snprintf(o + n, cap - n, "\\u%04x", c); }
    else o[n++] = c;
  }
  o[n] = 0; return n;
}

/* RA's SNES map: 0x00000 work RAM (7E0000 - 7FFFFF), 0x20000 cartridge save RAM */
static uint32_t ra_read(uint32_t a, uint8_t *buf, uint32_t n, rc_client_t *c) {
  if (a < 0x20000) {
    if (n > 0x20000 - a) n = 0x20000 - a;
    l2_read(a, buf, n);
    return n;
  }
  return l2_read_sram(a - 0x20000, buf, n);
}

static void server_call(const rc_api_request_t *r, rc_client_server_callback_t cb, void *ud, rc_client_t *c) {
  int slot = -1; for (int i = 0; i < NREQ; i++) if (!req[i].used) { slot = i; break; }
  rc_api_server_response_t fail = { "", 0, 0 };
  if (slot < 0 || !jvm) { fail.http_status_code = RC_API_SERVER_RESPONSE_RETRYABLE_CLIENT_ERROR; cb(&fail, ud); return; }
  JNIEnv *e = NULL; int att = 0;
  if ((*jvm)->GetEnv(jvm, (void **)&e, JNI_VERSION_1_6) != JNI_OK) { (*jvm)->AttachCurrentThread(jvm, &e, NULL); att = 1; }
  int id = req_next++; if (req_next > 1000000) req_next = 1;
  req[slot].used = id; req[slot].cb = cb; req[slot].ud = ud;
  jstring u = (*e)->NewStringUTF(e, r->url), p = r->post_data ? (*e)->NewStringUTF(e, r->post_data) : NULL,
          t = (*e)->NewStringUTF(e, r->content_type ? r->content_type : "application/x-www-form-urlencoded");
  (*e)->CallStaticVoidMethod(e, ncls, m_http, (jint)id, u, p, t);
  (*e)->DeleteLocalRef(e, u); if (p) (*e)->DeleteLocalRef(e, p); (*e)->DeleteLocalRef(e, t);
  if (att) (*jvm)->DetachCurrentThread(jvm);
}

static void on_event(const rc_client_event_t *ev, rc_client_t *c) {
  char b[420], t1[160], t2[200]; int n;
  switch (ev->type) {
  case RC_CLIENT_EVENT_ACHIEVEMENT_TRIGGERED: {
    char url[160] = ""; rc_client_achievement_get_image_url(ev->achievement, RC_CLIENT_ACHIEVEMENT_STATE_UNLOCKED, url, sizeof url);
    jesc(t1, sizeof t1, ev->achievement->title); jesc(t2, sizeof t2, ev->achievement->description);
    char u2[200]; jesc(u2, sizeof u2, url);
    snprintf(b, sizeof b, "{\"t\":\"ach\",\"title\":\"%s\",\"desc\":\"%s\",\"pts\":%u,\"img\":\"%s\"}", t1, t2, ev->achievement->points, u2);
    ev_push(b); break; }
  case RC_CLIENT_EVENT_GAME_COMPLETED: ev_push("{\"t\":\"done\"}"); break;
  case RC_CLIENT_EVENT_SERVER_ERROR:
    jesc(t1, sizeof t1, ev->server_error ? ev->server_error->error_message : "");
    n = snprintf(b, sizeof b, "{\"t\":\"err\",\"msg\":\"%s\"}", t1); (void)n; ev_push(b); break;
  case RC_CLIENT_EVENT_DISCONNECTED: ev_push("{\"t\":\"off\"}"); break;
  case RC_CLIENT_EVENT_RECONNECTED: ev_push("{\"t\":\"on\"}"); break;
  default: break;
  }
}

static void try_load(void);
static void on_login(int result, const char *msg, rc_client_t *c, void *ud) {
  if (result == RC_OK) {
    const rc_client_user_t *u = rc_client_get_user_info(c);
    login_st = 2; login_err[0] = 0;
    snprintf(uname, sizeof uname, "%s", u && u->username ? u->username : "");
    snprintf(dname, sizeof dname, "%s", u && u->display_name ? u->display_name : "");
    snprintf(token, sizeof token, "%s", u && u->token ? u->token : "");
    try_load();
  } else { login_st = 0; snprintf(login_err, sizeof login_err, "%s", msg ? msg : "login failed"); token[0] = 0; }
}
static void on_game(int result, const char *msg, rc_client_t *c, void *ud) {
  if (result == RC_OK) { game_st = 2; game_err[0] = 0; ev_push("{\"t\":\"game\"}"); }
  else { game_st = 3; snprintf(game_err, sizeof game_err, "%s", msg ? msg : "could not load game"); }
  free(want_rom); want_rom = NULL;
}
static void try_load(void) {
  if (!want_load || login_st != 2 || !want_rom || game_st == 1) return;
  want_load = 0; game_st = 1; game_err[0] = 0;
  rc_client_begin_identify_and_load_game(cl, RC_CONSOLE_SUPER_NINTENDO, want_path, want_rom, want_rom_n, on_game, NULL);
}

#define LOCK pthread_mutex_lock(&mu)
#define UNLOCK pthread_mutex_unlock(&mu)

EXPORT jint J(raInit)(JNIEnv *e, jclass c, jstring agent) {
  if (cl) return 0;
  pthread_mutexattr_t a; pthread_mutexattr_init(&a); pthread_mutexattr_settype(&a, PTHREAD_MUTEX_RECURSIVE); pthread_mutex_init(&mu, &a);
  (*e)->GetJavaVM(e, &jvm); ncls = (*e)->NewGlobalRef(e, c);
  m_http = (*e)->GetStaticMethodID(e, c, "httpRequest", "(ILjava/lang/String;Ljava/lang/String;Ljava/lang/String;)V");
  if (!m_http) return -1;
  cl = rc_client_create(ra_read, server_call);
  rc_client_set_event_handler(cl, on_event);
  rc_client_set_hardcore_enabled(cl, 0);
  return 0;
}
EXPORT jstring J(raAgentClause)(JNIEnv *e, jclass c) {
  char b[96] = ""; if (cl) rc_client_get_user_agent_clause(cl, b, sizeof b);
  return (*e)->NewStringUTF(e, b);
}
EXPORT void J(raLogin)(JNIEnv *e, jclass c, jstring u, jstring p, jboolean withToken) {
  if (!cl) return;
  const char *a = (*e)->GetStringUTFChars(e, u, 0), *b = (*e)->GetStringUTFChars(e, p, 0);
  LOCK; login_st = 1; login_err[0] = 0;
  if (withToken) rc_client_begin_login_with_token(cl, a, b, on_login, NULL);
  else rc_client_begin_login_with_password(cl, a, b, on_login, NULL);
  UNLOCK;
  (*e)->ReleaseStringUTFChars(e, u, a); (*e)->ReleaseStringUTFChars(e, p, b);
}
EXPORT void J(raLogout)(JNIEnv *e, jclass c) {
  if (!cl) return;
  LOCK; rc_client_logout(cl); login_st = 0; token[0] = uname[0] = dname[0] = 0; game_st = 0; UNLOCK;
}
/* Takes the ROM from disk itself (the page's hash is of the whole file, as RA expects). */
EXPORT void J(raLoadGame)(JNIEnv *e, jclass c, jstring path) {
  if (!cl) return;
  const char *p = (*e)->GetStringUTFChars(e, path, 0);
  FILE *f = fopen(p, "rb"); uint8_t *buf = NULL; long n = 0;
  if (f) { fseek(f, 0, SEEK_END); n = ftell(f); fseek(f, 0, SEEK_SET); buf = malloc(n); if (fread(buf, 1, n, f) != (size_t)n) { free(buf); buf = NULL; } fclose(f); }
  LOCK;
  if (cl && game_st) rc_client_unload_game(cl);
  game_st = 0; free(want_rom); want_rom = buf; want_rom_n = buf ? (size_t)n : 0;
  snprintf(want_path, sizeof want_path, "%s", p); want_load = buf != NULL;
  try_load();
  UNLOCK;
  (*e)->ReleaseStringUTFChars(e, path, p);
}
EXPORT void J(raUnload)(JNIEnv *e, jclass c) {
  if (!cl) return;
  LOCK; if (game_st) rc_client_unload_game(cl); game_st = 0; want_load = 0; free(want_rom); want_rom = NULL; UNLOCK;
}
EXPORT void J(raReset)(JNIEnv *e, jclass c) { if (!cl) return; LOCK; if (game_st == 2) rc_client_reset(cl); UNLOCK; }
EXPORT void J(raResponse)(JNIEnv *e, jclass c, jint id, jint status, jbyteArray body) {
  if (!cl) return;
  jsize n = body ? (*e)->GetArrayLength(e, body) : 0;
  char *buf = malloc(n + 1);
  if (n) (*e)->GetByteArrayRegion(e, body, 0, n, (jbyte *)buf);
  buf[n] = 0;
  LOCK;
  for (int i = 0; i < NREQ; i++) if (req[i].used == id) {
    rc_client_server_callback_t cb = req[i].cb; void *ud = req[i].ud; req[i].used = 0;
    rc_api_server_response_t r = { buf, (size_t)n, status };
    cb(&r, ud); break;
  }
  UNLOCK; free(buf);
}
/* called after every emulated frame from runFrame */
static volatile int blocked;
EXPORT void J(raBlock)(JNIEnv *e, jclass c, jboolean b) { blocked = b ? 1 : 0; }
void ra_frame(void) { if (!blocked && cl && game_st == 2) { LOCK; rc_client_do_frame(cl); UNLOCK; } }

EXPORT jstring J(raStatus)(JNIEnv *e, jclass c) {
  static char out[1400]; char a[200], b[200], g[260], er[260], gt[260] = "";
  LOCK;
  jesc(a, sizeof a, uname); jesc(b, sizeof b, dname); jesc(er, sizeof er, login_err); jesc(g, sizeof g, game_err);
  int core = 0, unl = 0, pts = 0, ptsu = 0, gid = 0; char img[200] = "";
  if (cl && game_st == 2) {
    rc_client_user_game_summary_t s; rc_client_get_user_game_summary(cl, &s);
    core = s.num_promoted_achievements; unl = s.num_unlocked_achievements; pts = s.points_available; ptsu = s.points_unlocked;
    const rc_client_game_t *gm = rc_client_get_game_info(cl);
    if (gm) { char t[220]; jesc(t, sizeof t, gm->title); snprintf(gt, sizeof gt, "%s", t); gid = gm->id; char u[160] = ""; rc_client_game_get_image_url(gm, u, sizeof u); jesc(img, sizeof img, u); }
  }
  snprintf(out, sizeof out,
    "{\"login\":%d,\"user\":\"%s\",\"name\":\"%s\",\"lerr\":\"%s\",\"game\":%d,\"gerr\":\"%s\",\"title\":\"%s\",\"gid\":%d,\"img\":\"%s\",\"count\":%d,\"unlocked\":%d,\"pts\":%d,\"ptsu\":%d}",
    login_st, a, b, er, game_st, g, gt, gid, img, core, unl, pts, ptsu);
  UNLOCK;
  return (*e)->NewStringUTF(e, out);
}
EXPORT jstring J(raToken)(JNIEnv *e, jclass c) { LOCK; char t[300]; snprintf(t, sizeof t, "%s", token); UNLOCK; return (*e)->NewStringUTF(e, t); }
EXPORT jstring J(raPoll)(JNIEnv *e, jclass c) {
  char b[420] = ""; LOCK;
  if (ev_h < ev_t) { snprintf(b, sizeof b, "%s", evq[ev_h % NEV]); ev_h++; }
  UNLOCK; return (*e)->NewStringUTF(e, b);
}
/* the achievement list, grouped like RA's own: [{b:bucket label, a:[{id,t,d,p,u,img,pr}]}] */
EXPORT jstring J(raList)(JNIEnv *e, jclass c) {
  size_t cap = 200000, n = 0; char *o = malloc(cap); o[n++] = '[';
  LOCK;
  rc_client_achievement_list_t *l = (cl && game_st == 2) ? rc_client_create_achievement_list(cl, RC_CLIENT_ACHIEVEMENT_CATEGORY_PROMOTED, RC_CLIENT_ACHIEVEMENT_LIST_GROUPING_LOCK_STATE) : NULL;
  if (l) for (uint32_t i = 0; i < l->num_buckets; i++) {
    const rc_client_achievement_bucket_t *bk = &l->buckets[i];
    char lb[160]; jesc(lb, sizeof lb, bk->label);
    if (n + 400 > cap) break;
    n += snprintf(o + n, cap - n, "%s{\"b\":\"%s\",\"a\":[", i ? "," : "", lb);
    for (uint32_t k = 0; k < bk->num_achievements; k++) {
      const rc_client_achievement_t *a = bk->achievements[k];
      if (n + 900 > cap) break;
      char t[240], d[400], u[180] = "", ju[220]; jesc(t, sizeof t, a->title); jesc(d, sizeof d, a->description);
      rc_client_achievement_get_image_url(a, a->unlocked ? RC_CLIENT_ACHIEVEMENT_STATE_UNLOCKED : RC_CLIENT_ACHIEVEMENT_STATE_ACTIVE, u, sizeof u); jesc(ju, sizeof ju, u);
      n += snprintf(o + n, cap - n, "%s{\"id\":%u,\"t\":\"%s\",\"d\":\"%s\",\"p\":%u,\"u\":%d,\"img\":\"%s\",\"pr\":\"%s\"}",
                    k ? "," : "", a->id, t, d, a->points, a->unlocked ? 1 : 0, ju, a->measured_progress);
    }
    n += snprintf(o + n, cap - n, "]}");
  }
  if (l) rc_client_destroy_achievement_list(l);
  UNLOCK;
  o[n++] = ']'; o[n] = 0;
  jstring r = (*e)->NewStringUTF(e, o); free(o); return r;
}
