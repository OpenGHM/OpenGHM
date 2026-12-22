#!/usr/bin/perl -w

#######################################################################
#
#	This code reads data from spatial aggregation NetCDF files.
#
#	Written by Dr. A. Proussevitch (alex.proussevitch@unh.edu)
#
#	December 2009
#	Last modified-	September 2018
#
#	Example-
#	nc_aggr_read.pl apcp /net/home/bm/alexp/PICS/polygon_aggregation/apcp.mon.mean.koeppen_us.nc > test.csv
#
#######################################################################

use strict;
use Getopt::Long;
use File::Basename;
use PDL;
use PDL::Char;
use PDL::NetCDF;
use PDL::NiceSlice;
use Fcntl;
use Time::JulianDay;

#######################################################################

my ($help, $sep, $round, $multiplier) =
(     0,   "\t", '%.4f',      1);
						# Get command line options
usage() if !GetOptions('h'=>\$help, 'sep=s'=>\$sep, 'rnd=s'=>\$round, 'm=f'=>\$multiplier) or $help;

my $var  = shift() or usage();
my $file = shift() or usage();

#######################################################################
####################     Extract Data    ##############################

my @data = get_NetCDF_var($file,$var);
my @id   = get_NetCDF_var($file,'id');
my @name = get_NetCDF_var($file,'name',{CHAR=>1});
my @time = get_NetCDF_var($file,'time');
my $noDt = get_NetCDF_att($file,$var,'_FillValue')	||
	   get_NetCDF_att($file,$var,'missing_value')	|| -9999;

my @size = (scalar(@id),scalar(@time));
my $jd   = julian_day(1900,1,1);
my @date = map sprintf("%04d-%02d-%02d",inverse_julian_day($_+$jd)),@time;
map {$_*=$multiplier if $_ != $noDt} @data;

#######################################################################
#################     Organize and print results    ###################

printf "$sep\"Polygon ID->\"$sep%s\n",join($sep,@name);
printf "\"Date\"$sep\"Days since 1900-01-01\"$sep%s\n",join($sep,@id);

for (my $i=0; $i<$size[1]; $i++)
{
#   my @row = map $data[$_*$size[1]+$i],0..$#id;	Old data order
#   printf "$time[$i]\t%s\n",join("\t",@row);
  printf "$date[$i]$sep$time[$i]$sep%s\n",
	join($sep, map(sprintf("$round",$_),splice(@data,0,$size[0])));
}

exit;

#######################################################################
######################  Functions  ####################################

sub get_NetCDF_var

{
  my ($file, $var_name, $options) = @_;
  my  @list;

  my $ncobj = PDL::NetCDF->new ($file, {MODE => O_RDONLY});
    if ($$options{CHAR}) {
      my @dimSize = map $ncobj->dimsize($_), @{$ncobj->getdimensionnames($var_name)};
	 @list    = map $ncobj->get($var_name,[$_,0],[1,$dimSize[1]]),0..$dimSize[0]-1;
	 map s/^'(.*?)[\s']+$/$1/, @list;
    }
    else {
      @list = $ncobj->get($var_name)->list;
    }
  $ncobj->close();

  return @list;
}

#######################################################################

sub get_NetCDF_att

{
  my ($file, $var_name, $att_name) = @_;

  my $ncobj	= PDL::NetCDF->new ($file, {MODE => O_RDONLY});
    my $att_val	= $ncobj->getatt($att_name,$var_name);
  $ncobj->close();

  return $att_val;
}

#######################################################################

#######################################################################

sub usage

{
  my $app_name = basename($0);
  print <<EOF;

Usage:
	$app_name [-h] [-m MULTIPLIER] [-rnd ROUND] [-sep SEPARATOR] VAR_NAME NetCDF_IN

Converts spatial aggregation NetCDF file to CSV format. Prints to STDOUT.

Options:

m	Multiply output value by the factor MULTIPLIER. Default is $multiplier.
rnd	Rounding format string. default is \"$round\".
sep	CSV file record separator. Dafault is \"\\t\".

Example:
$app_name -m 2592000 -rnd '%.2f' t2m /net/nfs/zero/data3/MERRA2/spatial_agg/MERRA2_t2m.country.nc > MERRA2_t2m.country.csv

EOF
  exit;
}

#######################################################################
