package io.pulsetrade.share;

import java.nio.ByteBuffer;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.util.Arrays;
import java.util.Base64;
import java.util.LinkedHashMap;
import javax.crypto.Cipher;
import javax.crypto.Mac;
import javax.crypto.spec.GCMParameterSpec;
import javax.crypto.spec.SecretKeySpec;
import org.json.JSONObject;
import static java.nio.charset.StandardCharsets.UTF_8;

/** Host half of the existing PulseTrade encrypted screen receiver. */
public final class PhoneWire {
    public interface Source {
        // Return only a new, permitted JPEG. A null frame clears the viewer.
        byte[] frame();
        void paired();
    }

    private static final SecureRandom RANDOM = new SecureRandom();
    private static final int HEADER = 47; // relay address plus request number
    private static final int WINDOW = 15000;
    public final String id = randomHex();
    private String secret = randomHex();
    private final String app = randomHex();
    private String lease, stream;
    private final Source source;
    private final LinkedHashMap<String, Long> seen = new LinkedHashMap<>();
    private long expires;
    private volatile boolean paired;
    private long lastFrame;

    public PhoneWire(Source source) { this.source = source; }
    public boolean isPaired() { return paired; }

    public synchronized String ticket() throws Exception {
        if (paired || expires != 0) throw new IllegalStateException();
        expires = System.currentTimeMillis() + 120000;
        JSONObject data = new JSONObject().put("protocol", "pulse-iq-1")
                .put("id", id).put("token", secret).put("expires", expires);
        return "PULSEIQ1." + Base64.getUrlEncoder().withoutPadding()
                .encodeToString(data.toString().getBytes(UTF_8));
    }

    private static byte[] random(int n) {
        byte[] out = new byte[n];
        RANDOM.nextBytes(out);
        return out;
    }
    private static String randomHex() { return hex(random(32)); }
    private static String hex(byte[] in) {
        StringBuilder out = new StringBuilder();
        for (byte b : in) out.append(Character.forDigit((b & 255) >> 4, 16)).append(Character.forDigit(b & 15, 16));
        return out.toString();
    }
    private static byte[] hash(byte[] bytes) throws Exception {
        return MessageDigest.getInstance("SHA-256").digest(bytes);
    }
    private Cipher cipher(int mode, String token, byte[] iv) throws Exception {
        byte[] bytes = new byte[32];
        for (int i = 0; i < 32; i++) bytes[i] = (byte)Integer.parseInt(token.substring(i*2,i*2+2),16);
        Mac mac = Mac.getInstance("HmacSHA256");
        mac.init(new SecretKeySpec(bytes, "HmacSHA256"));
        String dir = mode == Cipher.DECRYPT_MODE ? "request" : "response";
        byte[] key = mac.doFinal(("WUT2|" + id + "|" + dir).getBytes(UTF_8));
        Cipher c = Cipher.getInstance("AES/GCM/NoPadding");
        c.init(mode, new SecretKeySpec(key, "AES"), new GCMParameterSpec(128,iv));
        return c;
    }

    // Never send credentials or an error oracle for an unrecognized grant.
    public synchronized byte[] handle(byte[] message) throws Exception {
        if (message.length < HEADER+60 || message.length > HEADER+131072) return null;
        String token = secret;
        byte[] packet = Arrays.copyOfRange(message, HEADER, message.length);
        if (!MessageDigest.isEqual(hash(token.getBytes(UTF_8)),Arrays.copyOf(packet,32))) return null;
        byte[] iv = Arrays.copyOfRange(packet,32,44);
        byte[] plain = cipher(Cipher.DECRYPT_MODE,token,iv).doFinal(packet,44,packet.length-44);
        JSONObject request = new JSONObject(new String(plain, UTF_8));
        long now = System.currentTimeMillis();
        long at = request.getLong("at");
        seen.values().removeIf(until -> until < now);
        JSONObject result = new JSONObject().put("ok",false);
        if (at < now-WINDOW || at > now+WINDOW) result.put("error","clock");
        else if (seen.size()<128 && !seen.containsKey(hex(iv))) {
            seen.put(hex(iv), at+WINDOW);
            JSONObject value = dispatch(request.getJSONObject("body"), now);
            if (value != null) result.put("ok",true).put("value",value);
        }
        byte[] nonce = random(12);
        Cipher reply = cipher(Cipher.ENCRYPT_MODE,token,nonce);
        reply.updateAAD(hash(packet));
        byte[] answer = reply.doFinal(result.toString().getBytes(UTF_8));
        return ByteBuffer.allocate(HEADER+12+answer.length)
                .put(message,0,HEADER).put(nonce).put(answer).array();
    }

    private JSONObject dispatch(JSONObject body, long now) throws Exception {
        String op = body.optString("op");
        JSONObject value = new JSONObject();
        if (!paired) {
            String seed = body.optString("seed");
            if (!op.equals("pair") || !seed.matches("[a-f0-9]{64}") || now >= expires) return null;
            secret = hex(hash(("wut-peer-v2|grant|" + id + "|" + secret + "|" + seed).getBytes(UTF_8)));
            paired = true;
            source.paired();
            return value.put("id",id).put("platform","Android").put("grant",secret);
        }
        if (op.equals("info")) return value.put("id",id).put("platform","Android")
                .put("status","Online").put("appShare","view");
        if (!op.equals("sharedApp") || !id.equals(body.optString("host"))) return null;
        String action = body.optString("action");
        if (action.equals("list")) {
            lease = randomHex();
            stream = null;
            return value.put("lease",lease).put("mode","view").put("apps",
                    new org.json.JSONArray().put(new JSONObject().put("name","IQ Option").put("id",app)));
        }
        if (lease == null || !lease.equals(body.optString("lease")) || !app.equals(body.optString("app"))) return null;
        if (action.equals("open")) {
            stream = randomHex();
            return value.put("stream",stream);
        }
        if (stream == null || !stream.equals(body.optString("stream"))) return null;
        if (action.equals("leave")) {
            stream = lease = null;
            return value.put("done",true);
        }
        if (!action.equals("frame") || body.optBoolean("keyboard",true)) return null;
        if (now-lastFrame < 450) return value.put("state","wait");
        lastFrame = now;
        byte[] jpg = source.frame();
        if (jpg == null || jpg.length > 1000000) return value.put("state","paused");
        return value.put("state","ready").put("frame",randomHex())
                .put("jpeg",Base64.getEncoder().encodeToString(jpg));
    }
}
