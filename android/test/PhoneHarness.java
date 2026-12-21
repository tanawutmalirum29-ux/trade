package io.pulsetrade.share;

import java.awt.image.BufferedImage;
import java.io.ByteArrayOutputStream;
import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.util.Base64;
import javax.imageio.ImageIO;
import com.google.zxing.BarcodeFormat;
import com.google.zxing.common.BitMatrix;
import com.google.zxing.qrcode.QRCodeWriter;

// Exercise the APK's actual login, QR, encryption, and transport. Only the
// projected window is replaced with a generated test pattern on the JVM.
public final class PhoneHarness implements PhoneWire.Source,Link.Listener {
    private int count;
    public void ready(String ticket) {
        try {
            BitMatrix m = new QRCodeWriter().encode(ticket,BarcodeFormat.QR_CODE,720,720);
            BufferedImage b = new BufferedImage(m.getWidth(),m.getHeight(),BufferedImage.TYPE_INT_RGB);
            for (int y=0;y<b.getHeight();y++) for (int x=0;x<b.getWidth();x++)
                b.setRGB(x,y,m.get(x,y)?0:0xffffff);
            ByteArrayOutputStream data = new ByteArrayOutputStream();
            ImageIO.write(b,"png",data);
            System.out.println(Base64.getEncoder().encodeToString(data.toByteArray()));
        }catch(Exception e){System.exit(2);}
    }
    public void paired(){ System.out.println("paired"); }
    public byte[] frame(){
        if(++count>3)return null;
        try{
            BufferedImage b = new BufferedImage(360,640,BufferedImage.TYPE_INT_RGB);
            java.awt.Graphics g=b.getGraphics();
            g.setColor(new java.awt.Color(0x111d2b));g.fillRect(0,0,360,640);
            g.setColor(java.awt.Color.WHITE);
            g.drawString("IQ OPTION    /    DEMO TEST    "+count,25,50);
            for(int i=0;i<20;i++){
                g.setColor(new java.awt.Color(i%3==0?0xff626a:0x39ddbc));
                g.fillRect(25+15*i,390-9*i+(int)(26*Math.sin(i*2)),10,28);
            }
            g.dispose();
            ByteArrayOutputStream data=new ByteArrayOutputStream();
            ImageIO.write(b,"jpeg",data);
            return data.toByteArray();
        }catch(Exception e){throw new RuntimeException(e);}
    }
    public void ended(String message){ System.err.println(message); }
    public static void main(String[] args) throws Exception {
        BufferedReader input=new BufferedReader(new InputStreamReader(System.in));
        PhoneHarness host=new PhoneHarness();
        Link link=new Link(new PhoneWire(host),host);
        link.connect(input.readLine());
        input.readLine();
        link.end("Done");
        Thread.sleep(1200);
        System.exit(0);
    }
}
