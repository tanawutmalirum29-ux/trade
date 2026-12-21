package io.pulsetrade.share;

import java.io.IOException;
import java.util.concurrent.TimeUnit;
import okhttp3.*;
import okio.ByteString;
import org.json.JSONObject;

/** Only the PulseTrade site password is used, never an IQ password. */
public final class Link extends WebSocketListener {
    public static final String SITE = "https://pulsetrade.tanawutmalirum29.workers.dev";
    private static final OkHttpClient HTTP = new OkHttpClient.Builder()
            .followRedirects(false).followSslRedirects(false).retryOnConnectionFailure(false)
            .connectTimeout(10,TimeUnit.SECONDS).pingInterval(40,TimeUnit.SECONDS).build();
    private static final MediaType JSON = MediaType.parse("application/json");
    private volatile WebSocket ws;
    private volatile boolean closed;
    private String cookie;
    private final PhoneWire wire;
    private final Listener listener;
    public interface Listener {
        void ready(String ticket);
        void ended(String message);
    }
    public Link(PhoneWire wire, Listener listener) {
        this.wire=wire;
        this.listener=listener;
    }
    private Request.Builder request(String path) {
        return new Request.Builder().url(SITE+path).header("Origin",SITE).header("X-Pulse","paper");
    }
    public void connect(String password) {
        new Thread(()->{
            try {
                String login = new JSONObject().put("password",password).toString();
                try(Response res = HTTP.newCall(request("/api/login")
                        .post(RequestBody.create(JSON,login)).build()).execute()){
                    if (!res.isSuccessful()) {
                        end(res.code()==429?"ลองหลายครั้งเกินไป กรุณารอสักครู่":res.code()==401?
                                "รหัสเว็บไม่ถูกต้อง":"เข้าระบบไม่ได้ ลองใหม่อีกครั้ง");
                        return;
                    }
                    String value = res.header("Set-Cookie");
                    if(value==null || !value.startsWith("pulse_session=")) throw new IOException();
                    synchronized(this){
                        cookie=value.split(";",2)[0];
                        if(closed) { logout(); return; }
                        ws=HTTP.newWebSocket(request("/api/live").header("Cookie",cookie)
                                .header("X-Pulse-Channel",wire.id).build(),this);
                    }
                }
            } catch(Exception e){ end("เชื่อมต่อไม่ได้ ตรวจอินเทอร์เน็ตแล้วลองใหม่"); }
        },"PulseLogin").start();
    }
    @Override public void onOpen(WebSocket socket, Response response){
        if(closed){socket.cancel();return;}
        try {listener.ready(wire.ticket());}catch(Exception e){end("สร้าง QR ไม่สำเร็จ");}
    }
    @Override public void onMessage(WebSocket socket, ByteString bytes){
        if(closed || bytes.size()>131119)return;
        try{
            byte[] result=wire.handle(bytes.toByteArray());
            if(!closed && result!=null && !socket.send(ByteString.of(result)))end("การส่งภาพหยุดแล้ว");
        }catch(Exception ignored){ /* discard invalid authenticated packets */ }
    }
    @Override public void onClosing(WebSocket socket,int code,String reason){end("ปิดการเชื่อมต่อแล้ว");}
    @Override public void onFailure(WebSocket socket,Throwable error,Response r){end("จอหลุด กรุณาจับคู่ใหม่");}
    private void logout(){
        if(cookie==null)return;
        HTTP.newCall(request("/api/logout").header("Cookie",cookie)
                .post(RequestBody.create(JSON,"{}")).build()).enqueue(new Callback(){
            public void onResponse(Call call,Response response){response.close();}
            public void onFailure(Call call,IOException e){}
        });
        cookie=null;
    }
    public synchronized void end(String message){
        if(closed)return;
        closed=true;
        if(ws!=null)ws.close(1000,"Stopped");
        logout();
        listener.ended(message);
    }
}
